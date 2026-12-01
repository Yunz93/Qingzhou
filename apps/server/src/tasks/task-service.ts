import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  applyModePrefix,
  approvalDecision,
  effectiveApprovalPolicy,
  emptyRuntime,
  extractAtMentions,
  normalizeSessionStats,
  stripModePrefix,
  type ApprovalRequest,
  type AuthEntry,
  type ClientCommand,
  type FilePreviewPayload,
  type ModelRef,
  type PiResources,
  type ServerEvent,
  type TaskRecord,
  type TimelineImage,
  type TimelineMessage,
  type WorkItem,
  type WorkItemColumn,
  type WorkRunKind,
  type WorkRunStatus,
  type SkillUpdateApplyResult,
  type SkillUpdateCheckResult,
  type PiPackageCatalogResult,
} from "@qingzhou/protocol";
import type { AppConfig } from "../config.js";
import { piMessagesToTimeline } from "../pi/event-normalizer.js";
import { ProcessSupervisor } from "../pi/process-supervisor.js";
import { canTransition, isActiveProcessStatus, isBusyStatus, transition } from "../pi/state-machine.js";
import {
  assertAllowedCwd,
  isInsideRoot,
  isProtectedWriteTarget,
  resolveAllowedPath,
  userCwdRoots,
} from "../security/path-policy.js";
import { humanizeUserFacingError, isMissingCredentialError } from "../setup/pi-agent-dir.js";
import { EventDispatcher, type SocketLike } from "./event-dispatcher.js";
import { ensureCasualChatCwd } from "./casual-chat.js";
import { CheckpointStore } from "./checkpoints.js";
import { LEGACY_FILE_TREE_LIMIT, previewProjectFile, listProjectFiles } from "./file-browser.js";
import { assertGitRelativePath, commitGit, initGit, pushGit, readGitDiff, readGitStatus, restoreGit } from "./git-status.js";
import { RememberedApprovals } from "./remembered-approvals.js";
import { TaskShells } from "./task-shell.js";
import { scanPiResources, createProjectAgentsFile, setSkillEnabled, setExtensionEnabled, readContextFile, writeContextFile } from "./pi-resources.js";
import { fetchPiPackageCatalog } from "./pi-package-catalog.js";
import { installPiPackages } from "./pi-packages.js";
import { applySystemSkillUpdates, checkSystemSkillUpdates } from "./pi-skill-updates.js";
import { createModelChangeNotice, modelDisplayName } from "./model-change.js";
import { readPiDefaultModelSync, writePiDefaultModel } from "./pi-default-model.js";
import { assertPiSessionPath, listPiSessions, piSessionsRoot } from "./pi-sessions.js";
import { TaskStore } from "./task-store.js";
import { UploadStore } from "./upload-store.js";
import { WorkItemStore } from "./work-item-store.js";
import { TermController } from "./term-controller.js";
import { WorkItemController } from "./work-item-controller.js";
import { WorkflowService } from "./workflow-service.js";

export type SetupHints = {
  authConfigured: boolean;
  configuredProviders: string[];
  needsSetup: boolean;
  homeDir: string;
  workspaceRoot: string | null;
  authEntries: AuthEntry[];
  trustProject: boolean;
};

export class TaskService {
  readonly supervisor: ProcessSupervisor;
  private readonly events: EventDispatcher;
  private readonly queue: string[] = [];
  private drainingQueue = false;
  private queueWakeup?: ReturnType<typeof setTimeout>;
  private disposed = false;
  private readonly booting = new Map<string, Promise<void>>();
  private readonly abortFallback = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly queueEdits = new Set<string>();
  private static readonly ABORT_CONFIRM_MS = 8_000;
  private activeTaskId: string | null = null;
  private readonly uploads = new UploadStore();
  private readonly remembered: RememberedApprovals;
  private readonly checkpoints: CheckpointStore;
  private setupHints: SetupHints = {
    authConfigured: false,
    configuredProviders: [],
    needsSetup: true,
    homeDir: "",
    workspaceRoot: null,
    authEntries: [],
    trustProject: false,
  };
  private readonly resources = new Map<string, PiResources>();
  private readonly gitDiffs = new Map<string, string>();
  private readonly shells = new TaskShells();
  private readonly terms: TermController;
  private readonly work: WorkItemController;
  private readonly workflow: WorkflowService;

  private readonly workItems: WorkItemStore;
  private defaultModel: ModelRef | null = null;

  constructor(
    private config: AppConfig,
    private readonly store: TaskStore,
    public piVersion: string | null,
    public piError: string | null,
    workItems?: WorkItemStore,
  ) {
    this.workItems = workItems ?? new WorkItemStore(config.dataDir);
    this.supervisor = new ProcessSupervisor(
      config,
      (taskId, generation, error) => {
        void this.handleUnexpectedExit(taskId, generation, error);
      },
      (taskId, approval) => this.automaticApproval(taskId, approval),
      (taskId, errorMessage) => {
        void this.apply(taskId, "agent_settled", errorMessage);
      },
      (taskId) => {
        void this.apply(taskId, "abort_confirmed");
      },
    );
    this.terms = new TermController({
      shells: this.shells,
      requireTask: (taskId) => this.requireTask(taskId),
      emit: (taskId, type, payload) => this.emit(taskId, type as ServerEvent["type"], payload),
    });
    this.workflow = new WorkflowService({
      dataDir: config.dataDir,
      items: this.workItems,
      emit: () => this.emitWorkItems(),
      release: async (id) => {
        const item = this.workItems.get(id);
        const task = item?.taskId ? this.store.get(item.taskId) : undefined;
        if (!task) return;
        this.shells.dispose(task.id);
        await this.supervisor.stop(task.id);
        const stopped = await this.store.upsert({ ...task, status: "stopped", updatedAt: new Date().toISOString() });
        this.emit(task.id, "task.updated", { task: stopped });
        await this.drainQueue();
      },
      launch: async (id, cwd, kind, instruction, imageIds) => {
        this.adoptAllowedRoot(cwd);
        const item = this.workItems.get(id);
        const task = item?.taskId ? this.store.get(item.taskId) : undefined;
        if (task && task.cwd !== cwd) {
          if (this.supervisor.has(task.id)) await this.supervisor.stop(task.id);
          this.shells.dispose(task.id);
          const moved = await this.store.upsert({ ...task, cwd, status: "stopped", archivedAt: null, errorMessage: null, updatedAt: new Date().toISOString() });
          this.emit(task.id, "task.updated", { task: moved });
        }
        await this.work.launchWorkItem(id, kind, instruction, cwd, imageIds);
      },
    });
    this.work = new WorkItemController({
      workflow: this.workflow,
      store: this.store,
      workItems: this.workItems,
      supervisor: this.supervisor,
      emit: (taskId, type, payload) => this.emit(taskId, type, payload),
      createTask: (cwd, title, sessionPath) => this.createTask(cwd, title, sessionPath),
      activate: (taskId) => this.activate(taskId),
      abort: (taskId) => this.abort(taskId),
      prompt: (taskId, message, imageIds, mode, options) => this.prompt(taskId, message, imageIds, mode, options),
      apply: (taskId, event, errorMessage) => this.apply(taskId, event as Parameters<typeof transition>[1], errorMessage),
      removeQueued: (taskId) => this.removeQueued(taskId),
      cwdRoots: () => this.cwdRoots(),
      adoptAllowedRoot: (cwd) => this.adoptAllowedRoot(cwd),
      archiveTask: (taskId) => this.archiveLinkedTask(taskId),
      restoreTask: (taskId) => this.restoreLinkedTask(taskId),
    });


    this.events = new EventDispatcher((taskId) => this.supervisor.nextSequence(taskId));
    this.remembered = new RememberedApprovals(config.dataDir);
    this.checkpoints = new CheckpointStore(config.dataDir);
    this.defaultModel = readPiDefaultModelSync(config.piAgentDir);
    void this.remembered.load();
    this.supervisor.onEvent((event) => {
      this.events.dispatch(event);
      if (event.type === "approval.requested") {
        void this.apply(event.taskId, "approval_request");
        void this.syncActiveWorkRun(event.taskId, "waiting_approval");
      }
      if (event.type === "approval.resolved" && !this.supervisor.listApprovals().some((request) => request.taskId === event.taskId)) {
        void this.syncActiveWorkRun(event.taskId, "running");
        const task = this.store.get(event.taskId);
        if (task?.status === "waiting_approval") {
          void this.apply(event.taskId, "approval_resolved");
        }
      }
      if (event.type === "interaction.requested") {
        void this.syncActiveWorkRun(event.taskId, "waiting_input");
      }
      if (event.type === "interaction.resolved") {
        void this.syncActiveWorkRun(event.taskId, "running");
      }
      if (event.type === "message.started" || event.type === "tool.started") {
        void this.markUnread(event.taskId);
      }
    });
  }

  updateConfig(config: AppConfig): void {
    this.config = config;
    this.supervisor.updateConfig(config);
    this.defaultModel = readPiDefaultModelSync(config.piAgentDir);
  }

  setPi(version: string | null, error: string | null): void {
    this.piVersion = version;
    this.piError = error;
  }

  setSetupHints(hints: SetupHints): void {
    this.setupHints = hints;
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.queueWakeup);
    this.queue.length = 0;
    this.workflow.dispose();
    for (const taskId of [...this.abortFallback.keys()]) this.clearAbortFallback(taskId);
    this.shells.disposeAll();
  }

  async shutdown(): Promise<void> {
    this.dispose();
    await Promise.allSettled([
      ...this.store.getSnapshot().map((task) => this.supervisor.stop(task.id)),
      ...this.booting.values(),
    ]);
    await this.workflow.idle();
    await this.flushPersist();
  }

  addSocket(socket: SocketLike): void {
    this.events.addSocket(socket);
  }

  removeSocket(socket: SocketLike): void {
    this.events.removeSocket(socket);
  }

  /** Array order in the store is the persisted user order (newest first,
   *  manual drag-reorder as-is). Clicking/activating a task never moves it. */
  listTasks(): TaskRecord[] {
    return this.store.listVisible();
  }

  /** Durably flush coalesced task/work-item stores (shutdown). */
  async flushPersist(): Promise<void> {
    await Promise.all([this.store.flushSync(), this.workItems.flushSync(), this.workflow.flush()]);
  }

  storeUpload(id: string, mimeType: string, data: Buffer): boolean {
    return this.uploads.add(id, mimeType, data);
  }

  private async retainWorkImages(ids: string[] = []): Promise<void> {
    if (!ids.length) return;
    const directory = path.join(this.config.dataDir, "work-attachments");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    for (const id of ids) {
      const file = path.join(directory, `${createHash("sha256").update(id).digest("hex")}.json`);
      const current = this.uploads.peek([id])[0];
      if (current) await writeFile(file, JSON.stringify({ mimeType: current.mimeType, data: current.data.toString("base64") }), { mode: 0o600 });
      else {
        let saved: { mimeType: string; data: string };
        try { saved = JSON.parse(await readFile(file, "utf8")) as typeof saved; }
        catch { throw new Error("图片附件已过期，请重新上传后发送。"); }
        if (!this.uploads.add(id, saved.mimeType, Buffer.from(saved.data, "base64"))) throw new Error("附件缓存已满，请稍后重试。");
      }
    }
  }

  async handleCommand(command: ClientCommand): Promise<unknown> {
    if (command.type.startsWith("workflow.")) return this.workflow.handle(command);
    if (command.type.startsWith("workItem.") || command.type.startsWith("workProject.")) await this.workflow.ready;
    switch (command.type) {
      case "task.create":
        return this.createTask(command.payload.cwd, command.payload.title);
      case "session.tree":
        return this.emitSessionTree(command.taskId);
      case "session.branch":
        return this.branchSession(command.taskId, command.payload.entryId, command.payload.message);
      case "sessions.list":
        return this.listSessions(command.payload?.cwd);
      case "session.resume":
        return this.resumeSession(command.payload.sessionPath, command.payload.cwd, command.payload.title);
      case "session.export":
        return this.exportSession(command.taskId);
      case "resources.list":
        return this.emitResources(command.taskId);
      case "runtime.set":
        return this.setRuntime(command.taskId, command.payload);
      case "term.start":
        return this.startTerm(command.taskId, command.payload);
      case "term.input":
        return this.inputTerm(command.taskId, command.payload.data);
      case "term.resize":
        return this.resizeTerm(command.taskId, command.payload.cols, command.payload.rows);
      case "term.close":
        return this.closeTerm(command.taskId);
      case "term.run":
        return this.runTerm(command.taskId, command.payload.command);
      case "term.interrupt":
        return this.interruptTerm(command.taskId);
      case "term.openNative":
        return this.openNativeTerm(command.taskId);
      case "workItem.list":
        return this.emitWorkItems();
      case "workProject.create":
        return this.createWorkProject(command.payload.name, command.payload.cwd);
      case "workProject.select":
        return this.selectWorkProject(command.payload.id);
      case "workItem.create":
        return this.createWorkItem(
          command.payload.title,
          command.payload.description,
          command.payload.acceptanceCriteria,
          command.payload.cwd,
          command.payload.projectId,
          command.payload.start,
          command.payload.source,
        );
      case "workItem.update":
        return this.updateWorkItem(
          command.payload.id,
          command.payload.title,
          command.payload.description,
          command.payload.acceptanceCriteria,
        );
      case "workItem.start":
        return this.startWorkItem(command.payload.id, "initial", undefined, command.operationId);
      case "workItem.feedback":
        if (command.payload.imageIds?.length) await this.retainWorkImages(command.payload.imageIds);
        return this.feedbackWorkItem(command.payload.id, command.payload.text, command.operationId, command.payload.imageIds, command.payload.expectedDeliveryId);
      case "workItem.discuss":
        if (command.payload.imageIds?.length) await this.retainWorkImages(command.payload.imageIds);
        return this.work.discussWorkItem(command.payload.id, command.payload.text, command.operationId, command.payload.imageIds);
      case "workItem.stop":
        return this.stopWorkItem(command.payload.id);
      case "workItem.accept":
        return this.setWorkItemState(command.payload.id, "completed");
      case "workItem.reopen":
        return this.setWorkItemState(command.payload.id, "open");
      case "workItem.archive":
        return this.setWorkItemState(command.payload.id, "archived");
      case "workItem.delete":
        return this.deleteWorkItem(command.payload.id);
      case "workItem.reorder":
        return this.reorderWorkItem(command.payload.id, command.payload.beforeId);
      case "workItem.details":
        return this.workItemDetails(command.payload.id);
      case "workItem.append":
        return this.feedbackWorkItem(command.payload.id, command.payload.text, command.operationId);
      case "workItem.move":
        return this.legacyMoveWorkItem(command.payload.id, command.payload.column, command.payload.beforeId);
      case "task.activate": {
        const result = await this.activate(command.taskId);
        return { task: this.store.get(command.taskId), warm: result.warm };
      }
      case "task.rename":
        return this.rename(command.taskId, command.payload.title);
      case "task.archive":
        if (this.workItems.findByTaskId(command.taskId).length) throw new Error("这是需求对话。整理列表请使用隐藏；归档需求请在工作台操作。");
        return this.archive(command.taskId);
      case "task.listArchived":
        return { tasks: this.store.getSnapshot().filter((task) => task.archivedAt).sort((a, b) => b.archivedAt!.localeCompare(a.archivedAt!)) };
      case "task.restore":
        return this.restore(command.taskId);
      case "task.reorder":
        return this.reorderTasks(command.payload.cwd, command.payload.taskIds);
      case "prompt.send":
        return this.prompt(command.taskId, command.payload.message, command.payload.imageIds, "prompt", {
          clientMessageId: command.payload.clientMessageId,
        });
      case "prompt.steer":
        return this.prompt(command.taskId, command.payload.message, command.payload.imageIds, "steer", {
          clientMessageId: command.payload.clientMessageId,
        });
      case "prompt.followUp":
        return this.prompt(command.taskId, command.payload.message, command.payload.imageIds, "follow_up", {
          clientMessageId: command.payload.clientMessageId,
        });
      case "prompt.queue.edit":
        return this.editQueuedPrompt(command.taskId, command.payload);
      case "agent.abort":
        return this.abort(command.taskId);
      case "model.set": {
        const previous = this.requireTask(command.taskId).model;
        await this.supervisor.rpcData(command.taskId, {
          type: "set_model",
          provider: command.payload.provider,
          modelId: command.payload.modelId,
        });
        await this.refreshTaskModel(command.taskId);
        const next = this.requireTask(command.taskId).model;
        const from = modelDisplayName(previous);
        const to = modelDisplayName(next);
        const notice = createModelChangeNotice(
          `${previous?.provider ?? ""}/${previous?.id ?? ""}->${next?.provider ?? ""}/${next?.id ?? ""}`,
          from,
          to,
        );
        if (notice) this.supervisor.appendNotice(command.taskId, notice);
        return { ok: true };
      }
      case "model.default.set": {
        const written = await writePiDefaultModel(this.config.piAgentDir, {
          provider: command.payload.provider,
          id: command.payload.modelId,
        });
        this.defaultModel = this.resolveDefaultModel(written.provider, written.id);
        this.emitModelsUpdated(command.taskId);
        return { ok: true, defaultModel: this.defaultModel };
      }
      case "thinking.set":
        await this.supervisor.rpcData(command.taskId, {
          type: "set_thinking_level",
          level: command.payload.level,
        });
        await this.refreshTaskModel(command.taskId);
        return { ok: true };
      case "approval.respond":
        return this.respondApproval(
          command.taskId,
          command.payload.requestId,
          command.payload.allow,
          command.payload.remember,
        );
      case "task.policy.set":
        return this.setPolicy(command.taskId, command.payload.mode, command.payload.approvalPolicy);
      case "session.fork":
        return this.forkSession(command.taskId, command.payload.messageId, command.payload.message);
      case "session.clone":
        return this.cloneSession(command.taskId);
      case "git.status":
        return this.emitGitStatus(command.taskId);
      case "checkpoint.list":
        return this.emitCheckpoints(command.taskId);
      case "checkpoint.restore":
        return this.restoreCheckpoint(command.taskId, command.payload);
      case "git.diff":
        return this.emitGitDiff(command.taskId);
      case "git.commit":
        return this.commitTaskGit(command.taskId, command.payload.message, command.payload.push);
      case "git.init":
        return this.initTaskGit(command.taskId);
      case "git.restore":
        return this.restoreTaskGit(command.taskId, command.payload.path);
      case "resources.reload":
        return this.reloadResources(command.taskId);
      case "resources.createAgents":
        return this.createAgentsFile(command.taskId);
      case "resources.read":
        return this.readResourceFile(command.taskId, command.payload.path);
      case "resources.write":
        return this.writeResourceFile(command.taskId, command.payload.path, command.payload.content);
      case "resources.skill.set":
        return this.setResourceSkill(command.taskId, command.payload.path, command.payload.enabled);
      case "resources.skill.updates":
        return this.checkResourceSkillUpdates(command.taskId, command.payload?.paths);
      case "resources.skill.update":
        return this.updateResourceSkills(command.taskId, command.payload?.paths);
      case "resources.extension.set":
        return this.setResourceExtension(command.taskId, command.payload.path, command.payload.enabled);
      case "resources.package.catalog":
        return this.catalogResourcePackages(command.taskId);
      case "resources.package.install":
        return this.installResourcePackages(command.taskId, command.payload.sources);
      case "files.open":
        return this.openFile(command.taskId, command.payload.path);
      case "interaction.respond":
        return this.respondInteraction(
          command.taskId,
          command.payload.requestId,
          command.payload.cancelled,
          command.payload.value,
        );
      case "commands.list":
        return this.emitCommands(command.taskId);
      case "session.compact":
        await this.supervisor.rpcData(command.taskId, {
          type: "compact",
          customInstructions: command.payload?.customInstructions,
        });
        await this.refreshStats(command.taskId);
        return { ok: true };
      case "session.stats":
        await this.refreshStats(command.taskId);
        return { ok: true };
      case "snapshot.request": {
        const snapshotTaskId = command.payload?.taskId ?? this.activeTaskId;
        // Warm snapshot: reuse cached models — refresh only on auth/settings paths.
        return this.buildSnapshot(snapshotTaskId, {
          includeTranscript: command.payload?.includeTranscript !== false,
          includeWorkBoard: command.payload?.includeWorkBoard !== false,
        });
      }
      case "files.tree":
        return this.fileTree(command.taskId);
      case "files.read":
        return this.filePreview(command.taskId, command.payload.path, {
          emit: command.payload.emit !== false,
        });
      case "task.search":
        return {
          tasks: this.listTasks().filter((task) => {
            const q = command.payload.query.trim().toLowerCase();
            if (!q) return true;
            return task.title.toLowerCase().includes(q) || task.cwd.toLowerCase().includes(q);
          }),
        };
      default:
        throw new Error("Unknown command");
    }
  }

  buildSnapshot(
    taskId: string | null,
    options?: { includeTranscript?: boolean; includeWorkBoard?: boolean },
  ): Record<string, unknown> {
    const includeTranscript = options?.includeTranscript !== false;
    const includeWorkBoard = options?.includeWorkBoard !== false;
    const tasks = this.listTasks();
    const activeId = taskId && tasks.some((task) => task.id === taskId) ? taskId : this.activeTaskId;
    const runtime = activeId ? this.supervisor.snapshot(activeId) : null;
    const active = activeId ? this.store.get(activeId) : undefined;
    return {
      tasks,
      activeTaskId: activeId,
      messages: includeTranscript ? (runtime?.messages ?? []) : undefined,
      tools: includeTranscript ? (runtime?.tools ?? []) : undefined,
      approval: runtime?.approval ?? null,
      models: runtime?.models ?? [],
      thinkingLevels: runtime?.thinkingLevels ?? ["off"],
      defaultModel: this.defaultModel,
      stats: runtime?.stats ?? null,
      piVersion: this.piVersion,
      piAvailable: Boolean(this.piVersion) && !this.piError,
      piError: this.piError,
      mutations: this.config.mutations,
      allowedRoots: this.config.allowedRoots,
      dataDir: this.config.dataDir,
      maxProcesses: this.config.maxProcesses,
      authConfigured: this.setupHints.authConfigured,
      configuredProviders: this.setupHints.configuredProviders,
      needsSetup: this.setupHints.needsSetup,
      homeDir: this.setupHints.homeDir || this.config.homeDir,
      workspaceRoot: this.setupHints.workspaceRoot,
      status: active?.status ?? "stopped",
      pendingApprovals: this.supervisor.listApprovals(),
      commands: runtime?.commands ?? [],
      runtime: runtime?.runtime ?? emptyRuntime(),
      resources: activeId ? this.resources.get(activeId) : undefined,
      sessionTree: includeTranscript ? (runtime?.sessionTree ?? []) : undefined,
      sessionLeafId: runtime?.sessionLeafId ?? null,
      authEntries: this.setupHints.authEntries,
      trustProject: this.config.trustProject,
      pendingInteractions: this.supervisor.listInteractions(),
      gitDiff: activeId ? (this.gitDiffs.get(activeId) ?? null) : null,
      workItems: includeWorkBoard ? this.workItems.list() : undefined,
      workProjects: includeWorkBoard ? this.workItems.listProjects() : undefined,
      activeProjectId: includeWorkBoard ? this.workItems.getActiveProjectId() : undefined,
      snapshotPartial: !includeTranscript || !includeWorkBoard,
      runtimeGeneration: activeId ? this.supervisor.getGeneration(activeId) : 0,
    };
  }

  private cwdRoots(): string[] {
    return userCwdRoots(this.config.homeDir, this.config.allowedRoots);
  }

  private adoptAllowedRoot(cwd: string): void {
    const resolved = path.resolve(cwd);
    if (this.config.allowedRoots.some((root) => isInsideRoot(resolved, path.resolve(root)))) {
      return;
    }
    this.updateConfig({
      ...this.config,
      allowedRoots: [...this.config.allowedRoots, resolved],
    });
  }

  private async createTask(cwd?: string, title?: string, sessionPath?: string): Promise<{ task: TaskRecord }> {
    const casual = !cwd?.trim();
    const roots = this.cwdRoots();
    const resolved = casual
      ? await ensureCasualChatCwd(this.config.homeDir, this.config.allowedRoots)
      : await assertAllowedCwd(cwd!.trim(), roots);
    this.adoptAllowedRoot(resolved);
    const now = new Date().toISOString();
    const task: TaskRecord = {
      schemaVersion: 1,
      id: randomUUID(),
      title: title?.trim() || (casual ? "随便聊聊" : path.basename(resolved) || "新对话"),
      cwd: resolved,
      sessionPath: sessionPath ?? null,
      status: "stopped",
      model: null,
      thinkingLevel: "off",
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
      archivedAt: null,
      unreadCount: 0,
      errorMessage: null,
      mode: "agent",
      approvalPolicy: "auto",
    };
    await this.store.upsert(task);
    this.activeTaskId = task.id;
    this.emit(task.id, "task.created", { task });
    // Return the task immediately; Pi boots in the background. prompt() awaits the same boot Promise.
    void this.activate(task.id).catch(() => {
      // Boot errors already land on task status / server.error via apply(spawn_failed).
    });
    return { task: this.store.get(task.id) ?? task };
  }

  private async rename(taskId: string, title: string): Promise<{ task: TaskRecord }> {
    const task = this.requireTask(taskId);
    const next = await this.store.upsert({
      ...task,
      title,
      updatedAt: new Date().toISOString(),
    });
    this.emit(taskId, "task.updated", { task: next });
    return { task: next };
  }

  private async archive(taskId: string): Promise<{ ok: true }> {
    await this.workflow.ready;
    for (const item of this.workItems.findByTaskId(taskId)) {
      if (this.workflow.enabled(item.projectId)) this.workflow.assertEditable(item.id);
    }
    const task = this.requireTask(taskId);
    // Persist archive first so an in-flight boot cannot resurrect the session.
    const next = await this.store.upsert({
      ...task,
      status: "stopped",
      archivedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    this.removeQueued(taskId);
    this.shells.dispose(taskId);
    if (this.activeTaskId === taskId) {
      this.activeTaskId = this.listTasks()[0]?.id ?? null;
    }
    this.emit(taskId, "task.archived", { taskId: next.id });
    await this.archiveLinkedWorkItems(taskId);

    // Stop Pi + drain in the background so archive RPC returns immediately.
    void (async () => {
      try {
        if (this.supervisor.has(taskId)) await this.supervisor.stop(taskId);
      } catch {
        // Best-effort; session is already archived.
      }
      await this.drainQueue().catch(() => undefined);
    })();
    return { ok: true };
  }

  /** Used by work-item archive cascade; skips missing/already-archived sessions. */
  private async archiveLinkedTask(taskId: string): Promise<{ ok: true }> {
    const task = this.store.get(taskId);
    if (!task || task.archivedAt) return { ok: true };
    return this.archive(taskId);
  }

  private async archiveLinkedWorkItems(taskId: string): Promise<void> {
    const linked = this.workItems.findByTaskId(taskId).filter((item) => item.state !== "archived");
    if (linked.length === 0) return;
    for (const item of linked) {
      if (this.workItems.activeRunForTask(taskId)) {
        await this.work.stopWorkItem(item.id);
      }
      await this.workItems.setState(item.id, "archived");
    }
    this.emitWorkItems();
  }

  private async restore(taskId: string): Promise<{ task: TaskRecord }> {
    const task = this.store.get(taskId);
    if (!task) throw new Error("找不到这个会话");
    if (!task.archivedAt) return { task };
    // Restoring only makes the saved conversation visible; activation owns Pi startup.
    await this.supervisor.stop(taskId);
    const current = this.store.get(taskId);
    if (!current) throw new Error("找不到这个会话");
    if (!current.archivedAt) return { task: current };
    if (current.archivedAt !== task.archivedAt) throw new Error("会话归档状态已变化，请重试");
    const next = await this.store.upsert({ ...current, archivedAt: null, status: "stopped", updatedAt: new Date().toISOString() });
    this.emit(taskId, "task.updated", { task: next });
    await this.restoreLinkedWorkItems(taskId);
    return { task: next };
  }

  /** Used by work-item reopen cascade; skips missing/already-visible sessions. */
  private async restoreLinkedTask(taskId: string): Promise<{ task: TaskRecord } | { ok: true }> {
    const task = this.store.get(taskId);
    if (!task) return { ok: true };
    if (!task.archivedAt) return { task };
    return this.restore(taskId);
  }

  private async restoreLinkedWorkItems(taskId: string): Promise<void> {
    const linked = this.workItems.findByTaskId(taskId).filter((item) => item.state === "archived");
    if (linked.length === 0) return;
    for (const item of linked) {
      // Prefer prior completed state when the item had been accepted before archive.
      await this.workItems.setState(item.id, item.completedAt ? "completed" : "open");
    }
    this.emitWorkItems();
  }

  private async reorderTasks(cwd: string, taskIds: string[]): Promise<{ ok: true }> {
    const members = this.store
      .listVisible()
      .filter((task) => task.cwd === cwd)
      .map((task) => task.id);
    const wanted = new Set(taskIds);
    if (members.length !== wanted.size || members.some((id) => !wanted.has(id))) {
      throw new Error("会话列表已变化，请刷新后重试。");
    }
    await this.store.persistReorder(cwd, taskIds);
    this.emit("", "tasks.reordered", { cwd, taskIds });
    return { ok: true };
  }

  async activate(taskId: string): Promise<{ warm: boolean }> {
    const task = this.requireTask(taskId);
    this.activeTaskId = taskId;
    const next = await this.store.upsert({
      ...task,
      lastOpenedAt: new Date().toISOString(),
      unreadCount: 0,
    });
    this.emit(taskId, "task.updated", { task: next });
    if (this.disposed || this.store.get(taskId)?.archivedAt) return { warm: false };
    if (this.supervisor.has(taskId)) {
      this.supervisor.touch(taskId);
      // Warm activate: reuse cached models (no RPC) so the UI still gets models.updated.
      const runtime = this.supervisor.snapshot(taskId);
      if (runtime) {
        this.emit(taskId, "models.updated", {
          models: runtime.models,
          thinkingLevels: runtime.thinkingLevels,
        });
      }
      void this.refreshStats(taskId);
      void this.drainQueue();
      return { warm: true };
    }
    if (this.booting.has(taskId)) {
      // Boot already in flight; prompt()/work-item start will await the same Promise.
      return { warm: false };
    }
    if (this.drainingQueue || this.queue.length || this.processSlotsUsed() >= this.config.maxProcesses) {
      if (!this.queue.includes(taskId)) {
        this.queue.push(taskId);
        await this.apply(taskId, "queued");
      }
      await this.drainQueue();
      return { warm: false };
    }
    // Do not await boot on the WS chain — return so abort/prompt/activate stay responsive.
    void this.startBoot(taskId).catch(() => undefined);
    return { warm: false };
  }

  private processSlotsUsed(): number {
    const pendingOnly = [...this.booting.keys()].filter((id) => !this.supervisor.has(id)).length;
    return this.supervisor.runningCount() + pendingOnly;
  }

  private async startBoot(taskId: string): Promise<void> {
    const pendingBoot = this.booting.get(taskId);
    if (pendingBoot) return pendingBoot;
    const boot = this.boot(taskId);
    this.booting.set(taskId, boot);
    try {
      await boot;
    } finally {
      this.booting.delete(taskId);
      void this.drainQueue();
    }
  }

  private async boot(taskId: string): Promise<void> {
    const existing = this.store.get(taskId);
    if (!existing || existing.archivedAt) return;
    await this.apply(taskId, existing.status === "error" ? "restart" : "activate");
    try {
      const task = this.store.get(taskId);
      if (this.disposed || !task || task.archivedAt) {
        if (this.supervisor.has(taskId)) await this.supervisor.stop(taskId);
        return;
      }
      const result = await this.supervisor.boot(task);
      const current = this.store.get(taskId);
      if (this.disposed || !current || current.archivedAt) {
        if (this.supervisor.has(taskId)) await this.supervisor.stop(taskId);
        return;
      }
      await this.store.upsert({
        ...current,
        sessionPath: result.sessionPath,
        model: result.model,
        thinkingLevel: result.thinkingLevel,
        errorMessage: null,
        updatedAt: new Date().toISOString(),
      });
      const runtime = this.supervisor.snapshot(taskId);
      if (runtime) {
        // Deliver the restored transcript before the UI enables an idle conversation.
        this.emit(taskId, "snapshot", this.buildSnapshot(taskId));
        this.emit(taskId, "models.updated", this.modelsUpdatedPayload(runtime.models, runtime.thinkingLevels));
        this.emit(taskId, "commands.updated", { commands: runtime.commands });
        this.emit(taskId, "runtime.status", runtime.runtime);
        this.emit(taskId, "session.tree", {
          nodes: runtime.sessionTree,
          leafId: runtime.sessionLeafId,
        });
      }
      await this.apply(taskId, "pi_ready");
      // Don't block pi_ready on resource scans / stats / work-item start.
      void this.emitResources(taskId).catch((error: unknown) => {
        if (!this.store.get(taskId)?.archivedAt) {
          console.warn(`[pi ${taskId}] resource scan failed:`, error instanceof Error ? error.message : error);
        }
      });
      void this.refreshStats(taskId);
      void this.tryStartWorkItemsForTask(taskId).catch((error) => {
        console.warn(
          `[work-item ${taskId}] start after boot failed:`,
          error instanceof Error ? error.message : error,
        );
      });
    } catch (error) {
      const current = this.store.get(taskId);
      if (this.disposed || !current || current.archivedAt) {
        if (this.supervisor.has(taskId)) await this.supervisor.stop(taskId).catch(() => undefined);
        return;
      }
      const message = humanizeUserFacingError(error);
      await this.apply(taskId, "spawn_failed", message);
      throw new Error(message);
    }
  }

  private async prompt(
    taskId: string,
    message: string,
    imageIds: string[] | undefined,
    mode: "prompt" | "steer" | "follow_up",
    options?: { recordedRun?: boolean; clientMessageId?: string },
  ): Promise<{ ok: true }> {
    const task = this.requireTask(taskId);
    this.assertWorkLinkedPrompt(taskId, mode, options);
    if (task.status === "queued") {
      throw new Error("正在排队，请稍等。");
    }
    if (task.status === "stopped" || task.status === "error") {
      await this.activate(taskId);
    }
    // A runtime is registered before Pi is ready; always wait for its boot.
    let pendingBoot = this.booting.get(taskId);
    if (!this.supervisor.has(taskId)) {
      const latestAfterActivate = this.requireTask(taskId);
      if (latestAfterActivate.status === "queued") {
        throw new Error("正在排队，请稍等。");
      }
      if (
        !pendingBoot &&
        (latestAfterActivate.status === "booting" ||
          latestAfterActivate.status === "stopped" ||
          latestAfterActivate.status === "error")
      ) {
        void this.startBoot(taskId).catch(() => undefined);
        pendingBoot = this.booting.get(taskId);
      }
    }
    if (pendingBoot) await pendingBoot;
    const latest = this.requireTask(taskId);
    // Pi queues `follow_up` until a later `prompt`. After settle that queue never
    // drains, so idle "continue the conversation" must be sent as `prompt`.
    const rpcMode: "prompt" | "steer" | "follow_up" =
      mode === "follow_up" && latest.status === "idle" ? "prompt" : mode;
    if (rpcMode === "prompt" && isBusyStatus(latest.status)) {
      throw new Error("正在回复。直接发送即可补充。");
    }
    if (rpcMode === "steer" && latest.status !== "running" && latest.status !== "waiting_approval") {
      throw new Error("只有正在回复时才能补充这条消息。");
    }
    if (rpcMode === "follow_up" && latest.status !== "running" && latest.status !== "waiting_approval") {
      throw new Error("只有正在回复时才能排队下一条消息。");
    }
    if (!this.supervisor.has(taskId)) {
      throw new Error("AI 还没启动");
    }

    if (options?.recordedRun && imageIds?.length) await this.retainWorkImages(imageIds);
    const uploaded = this.uploads.peek(imageIds ?? []);
    if (uploaded.length !== (imageIds?.length ?? 0)) throw new Error("图片附件已过期，请重新上传后发送。");
    const images = uploaded.map((item) => ({
      type: "image",
      data: item.data.toString("base64"),
      mimeType: item.mimeType,
    }));
    const pendingImages = uploaded.map((item, index): TimelineImage => {
      const dataUrl = `data:${item.mimeType};base64,${item.data.toString("base64")}`;
      return {
        mimeType: item.mimeType,
        name: `图片 ${index + 1}`,
        ...(dataUrl.length <= 1_500_000 ? { dataUrl } : {}),
      };
    });
    if (pendingImages.length > 0) this.supervisor.setPendingImages(taskId, pendingImages);
    if (options?.clientMessageId) this.supervisor.setPendingClientMessageId(taskId, options.clientMessageId);

    const expanded = await this.attachMentionedFiles(latest, message);
    const payload: Record<string, unknown> & { type: string } = {
      type: rpcMode,
      message: applyModePrefix(latest.mode ?? "agent", expanded),
    };
    if (images.length > 0) payload.images = images;

    try {
      await this.supervisor.rpcData(taskId, payload);
      this.uploads.consume(imageIds ?? []);
    } catch (error) {
      this.supervisor.setPendingImages(taskId, undefined);
      this.supervisor.setPendingClientMessageId(taskId, undefined);
      const raw = error instanceof Error ? error.message : String(error);
      const text = humanizeUserFacingError(error);
      const authHint = isMissingCredentialError(raw);
      const visible = (
        authHint
          ? "连不上 AI 服务商。打开设置登录或粘贴密钥。墨问不会显示完整密钥。"
          : text
      ).trim() || "发送失败";
      this.emit(taskId, "server.error", {
        code: authHint ? "pi.auth" : "pi.prompt",
        message: visible,
        authHint,
      });
      throw new Error(visible);
    }

    if (rpcMode === "prompt") {
      await this.apply(taskId, "prompt_accepted");
      if (task.title === path.basename(task.cwd) || task.title === "New task" || task.title === "新对话") {
        const titled = await this.store.upsert({
          ...this.requireTask(taskId),
          title: message.trim().slice(0, 72) || task.title,
          updatedAt: new Date().toISOString(),
        });
        this.emit(taskId, "task.updated", { task: titled });
      }
    }
    return { ok: true };
  }

  private async editQueuedPrompt(
    taskId: string,
    payload: { kind: "steering" | "followUp"; index: number; previousMessage: string; message: string },
  ): Promise<{ ok: true }> {
    const task = this.requireTask(taskId);
    if (task.status !== "running" && task.status !== "waiting_approval") {
      throw new Error("只有正在回复时才能修改队列消息。");
    }
    if (!this.supervisor.has(taskId)) throw new Error("AI 还没启动");
    if (this.queueEdits.has(taskId)) throw new Error("队列正在更新，请稍后再试。");
    this.queueEdits.add(taskId);

    try {
      const cleared = (await this.supervisor.rpcData(taskId, { type: "clear_queue" })) as {
        steering?: unknown;
        followUp?: unknown;
      };
      const queues = {
        steering: Array.isArray(cleared.steering) ? cleared.steering.filter((item): item is string => typeof item === "string") : [],
        followUp: Array.isArray(cleared.followUp) ? cleared.followUp.filter((item): item is string => typeof item === "string") : [],
      };
      const target = queues[payload.kind];
      const unchanged = target[payload.index] === payload.previousMessage;
      if (unchanged) target[payload.index] = payload.message.trim();

      for (const message of queues.steering) {
        await this.supervisor.rpcData(taskId, { type: "steer", message });
      }
      for (const message of queues.followUp) {
        await this.supervisor.rpcData(taskId, { type: "follow_up", message });
      }
      if (!unchanged) throw new Error("这条消息已经发送或发生变化，请重新编辑。");
      return { ok: true };
    } finally {
      this.queueEdits.delete(taskId);
    }
  }

  private async attachMentionedFiles(task: TaskRecord, message: string): Promise<string> {
    const mentions = extractAtMentions(message).slice(0, 6);
    if (mentions.length === 0) return message;
    const parts = [message];
    for (const mention of mentions) {
      try {
        const preview = await previewProjectFile(mention, task.cwd, this.config.allowedRoots);
        const content = preview.content.slice(0, 80_000);
        parts.push(`\n\n---\nAttached file: ${mention}\n\`\`\`\n${content}\n\`\`\``);
        if (preview.truncated || preview.content.length > 80_000) {
          parts.push("\n[truncated]");
        }
      } catch {
        // Missing or out-of-policy paths stay as @mentions in the prompt.
      }
    }
    return parts.join("");
  }

  private async abort(taskId: string): Promise<{ ok: true }> {
    const task = this.requireTask(taskId);
    if (task.status === "queued") {
      this.removeQueued(taskId);
      await this.apply(taskId, "dequeue");
      return { ok: true };
    }
    if (!isBusyStatus(task.status) && task.status !== "booting") {
      return { ok: true };
    }
    await this.apply(taskId, "abort");
    try {
      await this.supervisor.rpc(taskId, { type: "abort" });
    } catch {
      // Stay in aborting until Pi settles or the fallback timer fires.
    }
    this.scheduleAbortFallback(taskId);
    return { ok: true };
  }

  private scheduleAbortFallback(taskId: string): void {
    this.clearAbortFallback(taskId);
    this.abortFallback.set(
      taskId,
      setTimeout(() => {
        this.abortFallback.delete(taskId);
        const task = this.store.get(taskId);
        if (task?.status === "aborting") {
          void this.apply(taskId, "abort_confirmed");
        }
      }, TaskService.ABORT_CONFIRM_MS),
    );
  }

  private clearAbortFallback(taskId: string): void {
    const timer = this.abortFallback.get(taskId);
    if (timer) clearTimeout(timer);
    this.abortFallback.delete(taskId);
  }

  private async refreshTaskModel(taskId: string): Promise<void> {
    const state = (await this.supervisor.rpcData(taskId, { type: "get_state" })) as Record<string, unknown>;
    const modelObj = state.model as Record<string, unknown> | null;
    const next = await this.store.upsert({
      ...this.requireTask(taskId),
      model: modelObj
        ? {
            provider: String(modelObj.provider ?? "unknown"),
            id: String(modelObj.id ?? "unknown"),
            name: typeof modelObj.name === "string" ? modelObj.name : undefined,
          }
        : null,
      thinkingLevel: (state.thinkingLevel as TaskRecord["thinkingLevel"]) ?? "off",
      updatedAt: new Date().toISOString(),
    });
    this.emit(taskId, "task.updated", { task: next });
    const fastPatch: { fastModeEnabled?: boolean; fastModeActive?: boolean } = {};
    if (typeof state.fastModeEnabled === "boolean") fastPatch.fastModeEnabled = state.fastModeEnabled;
    if (typeof state.fastModeActive === "boolean") fastPatch.fastModeActive = state.fastModeActive;
    if (Object.keys(fastPatch).length > 0) {
      this.supervisor.patchRuntime(taskId, fastPatch);
    }
    await this.refreshAvailableModels(taskId);
  }

  private resolveDefaultModel(provider: string, id: string): ModelRef {
    for (const task of this.listTasks()) {
      const models = this.supervisor.snapshot(task.id)?.models ?? [];
      const found = models.find((model) => model.provider === provider && model.id === id);
      if (found) return { provider: found.provider, id: found.id, name: found.name };
    }
    return { provider, id };
  }

  private modelsUpdatedPayload(models: ModelRef[], thinkingLevels: TaskRecord["thinkingLevel"][]): {
    models: ModelRef[];
    thinkingLevels: TaskRecord["thinkingLevel"][];
    defaultModel: ModelRef | null;
  } {
    return { models, thinkingLevels, defaultModel: this.defaultModel };
  }

  private emitModelsUpdated(taskId: string, models?: ModelRef[], thinkingLevels?: TaskRecord["thinkingLevel"][]): void {
    const runtime = this.supervisor.snapshot(taskId);
    this.emit(taskId, "models.updated", this.modelsUpdatedPayload(
      models ?? runtime?.models ?? [],
      thinkingLevels ?? runtime?.thinkingLevels ?? ["off"],
    ));
  }

  private async refreshAvailableModels(taskId: string): Promise<void> {
    if (!this.supervisor.has(taskId)) return;
    const { models, thinkingLevels } = await this.supervisor.refreshAvailableModels(taskId);
    this.emitModelsUpdated(taskId, models, thinkingLevels);
  }

  private async refreshStats(taskId: string): Promise<void> {
    const runtime = this.supervisor.snapshot(taskId);
    let raw: unknown = null;
    try {
      raw = await this.supervisor.rpcData(taskId, { type: "get_session_stats" });
    } catch {
      // Stats RPC is optional on older Pi builds.
    }
    const stats = normalizeSessionStats(raw, {
      totalMessages: runtime?.messages.length,
      toolCalls: runtime?.tools.length,
      contextWindow: runtime?.models.find((model) => model.contextWindow)?.contextWindow,
    });
    this.supervisor.setStats(taskId, stats);
    this.emit(taskId, "session.stats", { stats });
  }

  private async fileTree(taskId: string) {
    const task = this.requireTask(taskId);
    const entries = await listProjectFiles(task.cwd, LEGACY_FILE_TREE_LIMIT + 1);
    const truncated = entries.length > LEGACY_FILE_TREE_LIMIT;
    if (truncated) entries.pop();
    const result = { entries, truncated };
    this.emit(taskId, "files.tree", result);
    return result;
  }

  private async filePreview(
    taskId: string,
    relativePath: string,
    options?: { emit?: boolean },
  ): Promise<FilePreviewPayload> {
    const task = this.requireTask(taskId);
    const preview = await previewProjectFile(relativePath, task.cwd, this.config.allowedRoots);
    if (options?.emit !== false) this.emit(taskId, "files.preview", preview);
    return preview;
  }

  private async setPolicy(
    taskId: string,
    mode: TaskRecord["mode"],
    approvalPolicy: TaskRecord["approvalPolicy"],
  ): Promise<{ task: TaskRecord }> {
    const task = this.requireTask(taskId);
    if (mode === "agent" && this.workItems.activeRunForTask(taskId)?.kind === "discussion") throw new Error("本轮是只读讨论，请结束讨论后开始实施。");
    const next = await this.store.upsert({
      ...task,
      mode,
      approvalPolicy,
      updatedAt: new Date().toISOString(),
    });
    this.emit(taskId, "task.updated", { task: next });
    return { task: next };
  }

  private async respondApproval(
    taskId: string,
    requestId: string,
    allow: boolean,
    remember?: boolean,
  ): Promise<{ ok: true }> {
    const pending = this.supervisor.getApproval(requestId);
    if (!pending || pending.taskId !== taskId) throw new Error("这条确认已经失效");
    if (allow) {
      await this.checkpointMutation(taskId, pending);
      if (remember) await this.remembered.remember(pending);
    }
    const ok = this.supervisor.respondApproval(requestId, allow);
    if (!ok) throw new Error("这条确认已经失效");
    return { ok: true };
  }

  private automaticApproval(taskId: string, approval: ApprovalRequest): Promise<boolean> | null {
    const task = this.store.get(taskId);
    if (!task || task.archivedAt) return Promise.resolve(false);
    const policy = effectiveApprovalPolicy(task.mode ?? "agent", task.approvalPolicy ?? "auto");
    let decision = approvalDecision(policy, approval);
    if (decision === null && this.remembered.match(approval)) decision = true;
    if (decision === null) return null;
    return decision ? this.checkpointMutation(taskId, approval).then(() => true) : Promise.resolve(false);
  }

  private async checkpointMutation(
    taskId: string,
    approval: ApprovalRequest,
  ): Promise<void> {
    if (approval.toolName !== "write" && approval.toolName !== "edit") return;
    const task = this.store.get(taskId);
    if (!task) return;
    await this.checkpoints.save(taskId, task.cwd, approval.target, approval.toolName);
    await this.emitCheckpoints(taskId);
  }

  private async emitCheckpoints(taskId: string): Promise<{ checkpoints: Awaited<ReturnType<CheckpointStore["list"]>> }> {
    const checkpoints = await this.checkpoints.list(taskId);
    this.emit(taskId, "checkpoints.updated", { checkpoints });
    return { checkpoints };
  }

  private async restoreCheckpoint(
    taskId: string,
    payload: { checkpointId?: string; path?: string },
  ): Promise<{ ok: true }> {
    const task = this.requireTask(taskId);
    if (payload.checkpointId) {
      await this.checkpoints.restore(taskId, payload.checkpointId, task.cwd);
    } else if (payload.path) {
      await this.checkpoints.restoreLatestByPath(taskId, payload.path, task.cwd);
    } else {
      throw new Error("请选择检查点或文件路径");
    }
    await this.emitCheckpoints(taskId);
    await this.emitGitStatus(taskId);
    return { ok: true };
  }

  private async emitGitStatus(taskId: string): Promise<{ git: Awaited<ReturnType<typeof readGitStatus>> }> {
    const task = this.requireTask(taskId);
    const git = await readGitStatus(task.cwd);
    this.emit(taskId, "git.status", git);
    return { git };
  }

  private runTerm(taskId: string, command: string): { ok: true } {
    return this.terms.runTerm(taskId, command);
  }

  private startTerm(taskId: string, payload?: { cols?: number; rows?: number }): { ok: true; shell: string; pid: number } {
    return this.terms.startTerm(taskId, payload);
  }

  private inputTerm(taskId: string, data: string): { ok: true } {
    return this.terms.inputTerm(taskId, data);
  }

  private resizeTerm(taskId: string, cols: number, rows: number): { ok: true } {
    return this.terms.resizeTerm(taskId, cols, rows);
  }

  private closeTerm(taskId: string): { ok: true } {
    return this.terms.closeTerm(taskId);
  }

  private interruptTerm(taskId: string): { ok: true } {
    return this.terms.interruptTerm(taskId);
  }

  private async openNativeTerm(taskId: string): Promise<{ ok: true }> {
    return this.terms.openNativeTerm(taskId);
  }

  private async emitGitDiff(taskId: string): Promise<{ diff: string }> {
    const task = this.requireTask(taskId);
    const diff = (await readGitDiff(task.cwd)) ?? "";
    this.gitDiffs.set(taskId, diff);
    this.emit(taskId, "git.diff", { diff });
    return { diff };
  }

  private async commitTaskGit(taskId: string, message: string, push?: boolean): Promise<{ ok: true }> {
    const task = this.requireTask(taskId);
    await commitGit(task.cwd, message);
    await this.emitGitStatus(taskId);
    await this.emitGitDiff(taskId);
    if (push) {
      void pushGit(task.cwd)
        .then(async () => {
          await this.emitGitStatus(taskId);
          await this.emitGitDiff(taskId);
        })
        .catch((error: unknown) => {
          const messageText = humanizeUserFacingError(error);
          this.emit(taskId, "server.error", { code: "git.push", message: messageText });
        });
    }
    return { ok: true };
  }

  private async restoreTaskGit(taskId: string, filePath?: string): Promise<{ ok: true }> {
    const task = this.requireTask(taskId);
    if (filePath) {
      const relative = assertGitRelativePath(filePath);
      await resolveAllowedPath(relative, task.cwd, this.config.allowedRoots);
      await restoreGit(task.cwd, relative);
    } else {
      await restoreGit(task.cwd);
    }
    await this.emitGitStatus(taskId);
    await this.emitGitDiff(taskId);
    return { ok: true };
  }

  private async initTaskGit(taskId: string): Promise<{ git: Awaited<ReturnType<typeof readGitStatus>> }> {
    const task = this.requireTask(taskId);
    const git = await initGit(task.cwd);
    this.emit(taskId, "git.status", git);
    await this.emitGitDiff(taskId);
    return { git };
  }

  private async reloadResources(taskId: string): Promise<PiResources> {
    this.requireTask(taskId);
    if (this.supervisor.has(taskId)) {
      // Don't block the WS chain on Pi reload_skills (can hang while busy).
      void this.supervisor.rpcData(taskId, { type: "reload_skills" }).catch(() => undefined);
    }
    const resources = await this.emitResources(taskId);
    void this.emitCommands(taskId).catch(() => undefined);
    return resources;
  }

  private async createAgentsFile(taskId: string): Promise<{ path: string; resources: PiResources }> {
    const task = this.requireTask(taskId);
    const relative = await createProjectAgentsFile(task.cwd);
    const resources = await this.reloadResources(taskId);
    await this.filePreview(taskId, relative);
    return { path: relative, resources };
  }

  private async resolveKnownContextFile(taskId: string, inputPath: string): Promise<string> {
    const task = this.requireTask(taskId);
    const resources = this.resources.get(taskId) ?? (await this.emitResources(taskId));
    const resolved = path.resolve(inputPath);
    const known = resources.agentsFiles.some((item) => path.resolve(item.path) === resolved);
    if (!known) throw new Error("只能打开已加载的约定文件");
    if (isProtectedWriteTarget(resolved)) throw new Error("这个文件不能改");
    const roots = [task.cwd, this.config.homeDir, this.config.piAgentDir, ...this.config.allowedRoots];
    if (!roots.some((root) => isInsideRoot(resolved, path.resolve(root)))) {
      throw new Error("约定文件超出允许范围");
    }
    return resolved;
  }

  private async readResourceFile(
    taskId: string,
    inputPath: string,
  ): Promise<{ path: string; content: string; truncated: boolean }> {
    this.requireTask(taskId);
    const resolved = await this.resolveKnownContextFile(taskId, inputPath);
    const preview = await readContextFile(resolved);
    return { path: resolved, ...preview };
  }

  private async writeResourceFile(
    taskId: string,
    inputPath: string,
    content: string,
  ): Promise<{ ok: true }> {
    this.requireTask(taskId);
    const resolved = await this.resolveKnownContextFile(taskId, inputPath);
    await writeContextFile(resolved, content);
    await this.reloadResources(taskId);
    return { ok: true };
  }

  private async checkResourceSkillUpdates(taskId: string, paths?: string[]): Promise<SkillUpdateCheckResult> {
    const task = this.requireTask(taskId);
    // Scan the filesystem only — do not wait on Pi reload_skills (can hang while booting).
    const resources = this.resources.get(taskId) ?? (await this.emitResources(taskId));
    return checkSystemSkillUpdates({
      skills: resources.skills,
      homeDir: this.config.homeDir,
      cwd: task.cwd,
      paths,
    });
  }

  private async updateResourceSkills(taskId: string, paths?: string[]): Promise<SkillUpdateApplyResult> {
    const task = this.requireTask(taskId);
    const resources = this.resources.get(taskId) ?? (await this.emitResources(taskId));
    const result = await applySystemSkillUpdates({
      skills: resources.skills,
      homeDir: this.config.homeDir,
      cwd: task.cwd,
      paths,
    });
    if (result.updated.length > 0) await this.reloadResources(taskId);
    return result;
  }

  private async setResourceSkill(
    taskId: string,
    skillMdPath: string,
    enabled: boolean,
  ): Promise<{ ok: true }> {
    const task = this.requireTask(taskId);
    const resources = this.resources.get(taskId) ?? (await this.emitResources(taskId));
    const skill = resources.skills.find((item) => path.resolve(item.path) === path.resolve(skillMdPath));
    if (!skill) throw new Error("找不到这个技能");
    await setSkillEnabled({
      skillMdPath: skill.path,
      enabled,
      cwd: task.cwd,
      homeDir: this.config.homeDir,
      agentDir: this.config.piAgentDir,
      scope: skill.scope,
    });
    await this.reloadResources(taskId);
    return { ok: true };
  }

  private async setResourceExtension(
    taskId: string,
    extensionPath: string,
    enabled: boolean,
  ): Promise<{ ok: true }> {
    const task = this.requireTask(taskId);
    const resources = this.resources.get(taskId) ?? (await this.emitResources(taskId));
    const extension = resources.extensions.find((item) => path.resolve(item.path) === path.resolve(extensionPath));
    if (!extension) throw new Error("找不到这个插件");
    await setExtensionEnabled({
      extensionPath: extension.path,
      enabled,
      cwd: task.cwd,
      homeDir: this.config.homeDir,
      agentDir: this.config.piAgentDir,
      scope: extension.scope,
    });
    await this.reloadResources(taskId);
    return { ok: true };
  }

  private async catalogResourcePackages(taskId: string): Promise<PiPackageCatalogResult> {
    this.requireTask(taskId);
    return fetchPiPackageCatalog();
  }

  private async installResourcePackages(
    taskId: string,
    sources: string[],
  ): Promise<{
    ok: true;
    installed: string[];
    already: string[];
    piInstallError: string | null;
    resources: PiResources;
  }> {
    this.requireTask(taskId);
    const resources = this.resources.get(taskId) ?? (await this.emitResources(taskId));
    const result = await installPiPackages({
      agentDir: this.config.piAgentDir,
      sources,
      packages: resources.packages,
      extensions: resources.extensions,
      piCommand: this.config.piCommand,
      prefixArgs: this.config.piPrefixArgs,
      extraEnv: this.config.piExtraEnv,
    });
    const next = await this.emitResources(taskId);
    void this.reloadResources(taskId).catch(() => undefined);
    if (result.piInstallError) throw new Error(result.piInstallError);
    return {
      ok: true,
      installed: result.installed,
      already: result.already,
      piInstallError: result.piInstallError,
      resources: next,
    };
  }

  private async openFile(taskId: string, relativePath: string): Promise<{ path: string }> {
    const task = this.requireTask(taskId);
    const resolved = await resolveAllowedPath(relativePath, task.cwd, this.config.allowedRoots);
    await this.filePreview(taskId, relativePath);
    return { path: resolved };
  }

  private async respondInteraction(
    taskId: string,
    requestId: string,
    cancelled?: boolean,
    value?: string,
  ): Promise<{ ok: true }> {
    this.requireTask(taskId);
    const ok = this.supervisor.respondInteraction(requestId, { cancelled, value });
    if (!ok) throw new Error("这条询问已经失效");
    return { ok: true };
  }

  private async emitCommands(taskId: string): Promise<{ commands: Array<{ name: string; description?: string; source?: string }> }> {
    const commands = await this.refreshCommands(taskId);
    this.emit(taskId, "commands.updated", { commands });
    return { commands };
  }

  private async refreshCommands(
    taskId: string,
  ): Promise<Array<{ name: string; description?: string; source?: string }>> {
    if (!this.supervisor.has(taskId)) return [];
    try {
      const data = (await this.supervisor.rpcData(taskId, { type: "get_commands" })) as {
        commands?: Array<{ name?: string; description?: string; source?: string }>;
      };
      const commands = (data.commands ?? [])
        .filter((item) => item.name)
        .map((item) => ({
          name: String(item.name),
          description: item.description,
          source: item.source,
        }));
      this.supervisor.setCommands(taskId, commands);
      return commands;
    } catch {
      return this.supervisor.snapshot(taskId)?.commands ?? [];
    }
  }

  private async forkSession(
    taskId: string,
    messageId: string,
    message?: string,
  ): Promise<{ ok: true; text?: string }> {
    this.assertWorkSessionNotRewritten(taskId);
    const task = this.requireTask(taskId);
    const runtime = this.supervisor.snapshot(taskId);
    const selected = runtime?.messages.find((item) => item.id === messageId);
    if (!selected || selected.role !== "user") {
      throw new Error("只能从你自己的消息重新来过");
    }
    if (isBusyStatus(task.status)) {
      throw new Error("正在回复，先停止再重试。");
    }
    const forks = (await this.supervisor.rpcData(taskId, { type: "get_fork_messages" })) as {
      messages?: Array<{ entryId?: string; text?: string }>;
    };
    const wanted = stripModePrefix(selected.text).trim();
    const match = (forks.messages ?? []).find((item) => stripModePrefix(item.text ?? "").trim() === wanted);
    if (!match?.entryId) {
      throw new Error("Pi 里找不到这条消息，没法从这里分叉。");
    }
    const result = (await this.supervisor.rpcData(taskId, { type: "fork", entryId: match.entryId })) as {
      cancelled?: boolean;
      text?: string;
    };
    if (result.cancelled) throw new Error("这次分叉被取消了");
    const messages = (await this.supervisor.rpcData(taskId, { type: "get_messages" })) as { messages?: unknown[] };
    this.supervisor.replaceMessages(taskId, piMessagesToTimeline(messages.messages ?? []));
    await this.supervisor.refreshSessionTree(taskId);
    this.supervisor.syncModelChangeNotices(taskId);
    this.emit(taskId, "snapshot", this.buildSnapshot(taskId));
    if (message?.trim()) {
      await this.prompt(taskId, message, undefined, "prompt");
    }
    return { ok: true, text: result.text };
  }

  private async emitSessionTree(
    taskId: string,
  ): Promise<{ nodes: Awaited<ReturnType<ProcessSupervisor["refreshSessionTree"]>>["nodes"]; leafId: string | null }> {
    this.requireTask(taskId);
    const tree = await this.supervisor.refreshSessionTree(taskId);
    this.emit(taskId, "session.tree", tree);
    return tree;
  }

  private async branchSession(taskId: string, entryId: string, message?: string): Promise<{ ok: true; text?: string }> {
    this.assertWorkSessionNotRewritten(taskId);
    const task = this.requireTask(taskId);
    if (isBusyStatus(task.status)) {
      throw new Error("正在回复，先停止再从这里分叉。");
    }
    const result = (await this.supervisor.rpcData(taskId, { type: "fork", entryId })) as {
      cancelled?: boolean;
      text?: string;
    };
    if (result.cancelled) throw new Error("这次分叉被取消了");
    const messages = (await this.supervisor.rpcData(taskId, { type: "get_messages" })) as { messages?: unknown[] };
    this.supervisor.replaceMessages(taskId, piMessagesToTimeline(messages.messages ?? []));
    await this.emitSessionTree(taskId);
    this.supervisor.syncModelChangeNotices(taskId);
    this.emit(taskId, "snapshot", this.buildSnapshot(taskId));
    if (message?.trim()) {
      await this.prompt(taskId, message, undefined, "prompt");
    }
    return { ok: true, text: result.text };
  }

  private async listSessions(cwd?: string): Promise<{ sessions: Awaited<ReturnType<typeof listPiSessions>> }> {
    const sessions = await listPiSessions(this.config.homeDir, cwd, this.config.piAgentDir);
    this.emit("", "sessions.listed", { sessions });
    return { sessions };
  }

  private async resumeSession(
    sessionPath: string,
    cwd?: string,
    title?: string,
  ): Promise<{ task: TaskRecord }> {
    const allowed = [
      piSessionsRoot(this.config.homeDir, this.config.piAgentDir),
      path.join(this.config.dataDir, "sessions"),
      ...this.config.allowedRoots,
    ];
    const resolvedSession = assertPiSessionPath(sessionPath, allowed);
    const listed = await listPiSessions(this.config.homeDir, undefined, this.config.piAgentDir);
    const match = listed.find((item) => path.resolve(item.path) === resolvedSession);
    const workspace = cwd?.trim() || match?.cwd;
    if (!workspace) {
      throw new Error("这个会话没有工作文件夹，请先选一个再恢复。");
    }
    const resolvedCwd = await assertAllowedCwd(workspace, this.cwdRoots());
    this.adoptAllowedRoot(resolvedCwd);
    return this.createTask(resolvedCwd, title || match?.name || match?.preview || "恢复的对话", resolvedSession);
  }

  private async exportSession(taskId: string): Promise<{ path: string }> {
    this.requireTask(taskId);
    const data = (await this.supervisor.rpcData(taskId, { type: "export_html" })) as { path?: string };
    if (!data.path) throw new Error("导出失败");
    return { path: data.path };
  }

  private async emitResources(taskId: string): Promise<PiResources> {
    const task = this.requireTask(taskId);
    const resources = await scanPiResources(
      task.cwd,
      this.config.homeDir,
      this.config.trustProject,
      this.config.piAgentDir,
    );
    this.resources.set(taskId, resources);
    this.emit(taskId, "resources.updated", resources);
    return resources;
  }

  async refreshCredentialModels(): Promise<void> {
    const live = this.store.getSnapshot().filter((task) => this.supervisor.has(task.id) || this.booting.has(task.id));
    await Promise.allSettled(live.map(async ({ id }) => {
      await this.booting.get(id);
      if (!this.supervisor.has(id)) return;
      await this.supervisor.reloadCredentialModels(id);
      await this.refreshAvailableModels(id);
    }));
  }

  async refreshResources(): Promise<void> {
    const taskId = this.activeTaskId;
    if (!taskId || !this.store.get(taskId)) return;
    try {
      await this.emitResources(taskId);
    } catch {
      // Resources are optional for the inspector.
    }
  }

  private async setRuntime(
    taskId: string,
    payload: { autoCompaction?: boolean; autoRetry?: boolean; fastMode?: boolean },
  ): Promise<{ ok: true }> {
    this.requireTask(taskId);
    if (payload.autoCompaction != null) {
      await this.supervisor.rpcData(taskId, {
        type: "set_auto_compaction",
        enabled: payload.autoCompaction,
      });
    }
    if (payload.autoRetry != null) {
      await this.supervisor.rpcData(taskId, {
        type: "set_auto_retry",
        enabled: payload.autoRetry,
      });
    }
    const patch: {
      autoCompaction?: boolean;
      autoRetry?: boolean;
      fastModeEnabled?: boolean;
      fastModeActive?: boolean;
    } = {};
    if (payload.autoCompaction != null) patch.autoCompaction = payload.autoCompaction;
    if (payload.autoRetry != null) patch.autoRetry = payload.autoRetry;
    if (payload.fastMode != null) {
      try {
        const data = (await this.supervisor.rpcData(taskId, {
          type: "set_fast_mode",
          enabled: payload.fastMode,
        })) as { enabled?: unknown; active?: unknown } | undefined;
        patch.fastModeEnabled = typeof data?.enabled === "boolean" ? data.enabled : payload.fastMode;
        patch.fastModeActive = typeof data?.active === "boolean" ? data.active : payload.fastMode;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/unavailable|unknown command|not found|unsupported|does not exist/i.test(message)) {
          throw new Error("当前模型不支持 Fast 模式。");
        }
        throw error;
      }
    }
    this.supervisor.patchRuntime(taskId, patch);
    return { ok: true };
  }

  private async cloneSession(taskId: string): Promise<{ task: TaskRecord }> {
    this.assertWorkSessionNotRewritten(taskId);
    const task = this.requireTask(taskId);
    const now = new Date().toISOString();
    const nextId = randomUUID();
    let sessionPath: string | null = null;
    if (task.sessionPath) {
      const sessionDir = path.join(this.config.dataDir, "sessions", nextId);
      await mkdir(sessionDir, { recursive: true });
      sessionPath = path.join(sessionDir, path.basename(task.sessionPath));
      await copyFile(task.sessionPath, sessionPath);
    }
    const cloned: TaskRecord = {
      ...task,
      id: nextId,
      title: `${task.title}（副本）`,
      sessionPath,
      status: "stopped",
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
      archivedAt: null,
      unreadCount: 0,
      errorMessage: null,
    };
    await this.store.upsert(cloned);
    this.activeTaskId = cloned.id;
    this.emit(cloned.id, "task.created", { task: cloned });
    void this.activate(cloned.id).catch(() => {
      // Keep the cloned task even if Pi is unavailable.
    });
    return { task: this.store.get(cloned.id) ?? cloned };
  }

  private async handleUnexpectedExit(taskId: string, generation: number, error: string): Promise<void> {
    if (this.supervisor.getGeneration(taskId) !== generation && this.supervisor.has(taskId)) {
      return;
    }
    await this.supervisor.stop(taskId, "SIGKILL");
    await this.apply(taskId, "pi_exit", error);
    void this.drainQueue().catch(() => undefined);
  }

  private async drainQueue(): Promise<void> {
    if (this.drainingQueue || this.disposed || !this.queue.length) return;
    this.drainingQueue = true;
    try {
      while (this.queue.length) {
        const nextId = this.queue[0]!;
        const next = this.store.get(nextId);
        if (!next || next.archivedAt) { this.queue.shift(); continue; }
        if (this.processSlotsUsed() < this.config.maxProcesses) {
          this.queue.shift();
          void this.startBoot(nextId).catch(() => undefined);
          continue;
        }
        const idle = this.supervisor.listWarmIdle(this.activeTaskId ?? undefined).find(({ taskId }) =>
          !this.booting.has(taskId) && this.store.get(taskId)?.status === "idle" && !this.workItems.activeRunForTask(taskId),
        );
        if (!idle) return;
        // Let a selected saved conversation reclaim an idle slot immediately. For
        // bursts of new tasks, retry when the warm process's startup grace expires.
        const waitMs = next.sessionPath && next.id === this.activeTaskId ? 0 : idle.lastUsedAt + 3_000 - Date.now();
        if (waitMs > 0) {
          clearTimeout(this.queueWakeup);
          this.queueWakeup = setTimeout(() => { void this.drainQueue(); }, waitMs);
          return;
        }
        const stopping = this.supervisor.stop(idle.taskId);
        await Promise.all([stopping, this.apply(idle.taskId, "evict")]);
      }
    } finally {
      this.drainingQueue = false;
    }
  }

  private removeQueued(taskId: string): void {
    const index = this.queue.indexOf(taskId);
    if (index >= 0) this.queue.splice(index, 1);
  }

  private async markUnread(taskId: string): Promise<void> {
    if (this.activeTaskId === taskId) return;
    const task = this.store.get(taskId);
    if (!task) return;
    const next = await this.store.upsert({
      ...task,
      unreadCount: task.unreadCount + 1,
      updatedAt: new Date().toISOString(),
    });
    this.emit(taskId, "task.updated", { task: next });
  }

  private async apply(
    taskId: string,
    event: Parameters<typeof transition>[1],
    errorMessage?: string,
  ): Promise<TaskRecord> {
    const task = this.requireTask(taskId);
    if (!canTransition(task.status, event)) {
      return task;
    }
    const status = transition(task.status, event);
    if (task.status === "aborting" && status !== "aborting") {
      this.clearAbortFallback(taskId);
    }
    const next = await this.store.upsert({
      ...task,
      status,
      errorMessage: status === "error" ? errorMessage ?? task.errorMessage ?? "Pi error" : null,
      updatedAt: new Date().toISOString(),
    });
    this.emit(taskId, "agent.status", { status: next.status, errorMessage: next.errorMessage ?? null });
    this.emit(taskId, "task.updated", { task: next });
    const failure = next.status === "error" ? next.errorMessage : event === "agent_settled" ? errorMessage : null;
    if (failure) {
      const run = this.workItems.activeRunForTask(taskId);
      if (run) {
        await this.workItems.updateRun(run.id, {
          status: "failed",
          errorMessage: failure,
        });
        this.emitWorkItems();
        const snapshot = this.supervisor.snapshot(taskId);
        await this.workflow.captureTranscript(run.objectiveId, run.id, snapshot?.messages ?? [], snapshot?.tools ?? []);
        await this.workflow.settled(run.objectiveId, false);
      }
    } else if (event === "abort_confirmed") {
      await this.syncActiveWorkRun(taskId, "aborted");
      for (const item of this.workItems.findByTaskId(taskId)) await this.workflow.settled(item.id, false);
    }
    if (event === "agent_settled" && !failure) {
      void this.refreshStats(taskId);
      if (
        (task.status === "running" || task.status === "waiting_approval") &&
        this.workItems.findByTaskId(taskId).length === 0
      ) {
        this.emit(taskId, "notification.shown", { message: "回复完成", notifyType: "info" });
      }
      void this.onWorkItemSettled(taskId).then(() => this.drainQueue()).catch((error) => {
        this.emit(taskId, "server.error", { code: "workItem.settle", message: humanizeUserFacingError(error) });
      });
    }
    if (failure) {
      // Banner + toast: server.error sticks in the workbench; notification is OS/toast.
      this.emit(taskId, "server.error", { code: "task.error", message: failure });
      this.emit(taskId, "notification.shown", { message: failure, notifyType: "error" });
    }
    if (status === "idle") void this.drainQueue();
    return next;
  }

  private requireTask(taskId: string): TaskRecord {
    const task = this.store.get(taskId);
    if (!task || task.archivedAt) {
      throw new Error("找不到这个对话");
    }
    return task;
  }

  private assertWorkLinkedPrompt(
    taskId: string,
    mode: "prompt" | "steer" | "follow_up",
    options?: { recordedRun?: boolean; clientMessageId?: string },
  ): void {
    this.work.assertWorkLinkedPrompt(taskId, mode, options);
  }

  private assertWorkSessionNotRewritten(taskId: string): void {
    this.work.assertWorkSessionNotRewritten(taskId);
  }

  private emitWorkItems(): {
    items: ReturnType<WorkItemStore["list"]>;
    projects: ReturnType<WorkItemStore["listProjects"]>;
    activeProjectId: string | null;
  } {
    return this.work.emitWorkItems();
  }

  private async createWorkProject(name: string, cwd: string): Promise<{ project: ReturnType<WorkItemStore["listProjects"]>[number] }> {
    return this.work.createWorkProject(name, cwd);
  }

  private async selectWorkProject(id: string): Promise<{ project: ReturnType<WorkItemStore["listProjects"]>[number] }> {
    return this.work.selectWorkProject(id);
  }

  private async createWorkItem(
    title: string,
    description: string | undefined,
    acceptanceCriteria: string | undefined,
    cwd: string | undefined,
    projectId?: string,
    start = false,
    source?: WorkItem["source"],
  ): Promise<{ item: WorkItem }> {
    return this.work.createWorkItem(title, description, acceptanceCriteria, cwd, projectId, start, source);
  }

  private async updateWorkItem(
    id: string,
    title?: string,
    description?: string,
    acceptanceCriteria?: string,
  ): Promise<{ item: WorkItem }> {
    return this.work.updateWorkItem(id, title, description, acceptanceCriteria);
  }

  private workItemDetails(id: string): ReturnType<WorkItemStore["getDetails"]> {
    return this.work.workItemDetails(id);
  }

  private async feedbackWorkItem(id: string, text: string, requestId?: string, imageIds?: string[], expectedDeliveryId?: string): Promise<{ item: WorkItem }> {
    return this.work.feedbackWorkItem(id, text, requestId, imageIds, expectedDeliveryId);
  }

  private async startWorkItem(
    id: string,
    kind: WorkRunKind,
    explicitInstruction?: string,
    requestId?: string,
  ): Promise<{ item: WorkItem }> {
    return this.work.startWorkItem(id, kind, explicitInstruction, requestId);
  }

  private async stopWorkItem(id: string): Promise<{ item: WorkItem }> {
    return this.work.stopWorkItem(id);
  }

  private async setWorkItemState(id: string, state: "open" | "completed" | "archived"): Promise<{ item: WorkItem }> {
    return this.work.setWorkItemState(id, state);
  }

  private async deleteWorkItem(id: string): Promise<{ ok: true }> {
    return this.work.deleteWorkItem(id);
  }

  private async reorderWorkItem(id: string, beforeId?: string | null): Promise<{ item: WorkItem }> {
    return this.work.reorderWorkItem(id, beforeId);
  }

  private async legacyMoveWorkItem(
    id: string,
    column: WorkItemColumn,
    beforeId?: string | null,
  ): Promise<{ item: WorkItem }> {
    return this.work.legacyMoveWorkItem(id, column, beforeId);
  }

  private async tryStartWorkItemsForTask(taskId: string): Promise<void> {
    return this.work.tryStartWorkItemsForTask(taskId);
  }

  private async onWorkItemSettled(taskId: string): Promise<void> {
    return this.work.onWorkItemSettled(taskId);
  }

  private async syncActiveWorkRun(taskId: string, status: WorkRunStatus): Promise<void> {
    return this.work.syncActiveWorkRun(taskId, status);
  }

  emit(taskId: string, type: ServerEvent["type"], payload: unknown): void {
    this.events.emit(taskId, type, payload);
  }

  sendTo(socket: SocketLike, taskId: string, type: ServerEvent["type"], payload: unknown): void {
    this.events.sendTo(socket, taskId, type, payload);
  }

  broadcast(event: ServerEvent): void {
    this.events.dispatch(event);
  }

  restoredMessages(taskId: string): TimelineMessage[] {
    return this.supervisor.snapshot(taskId)?.messages ?? [];
  }
}

export { isActiveProcessStatus };
