import { useMemo } from "react";
import type { Delivery, Verification } from "@qingzhou/protocol";
import { changedTestCases, testCounts } from "../../lib/test-evidence";
import { VerificationDetails } from "./VerificationDetails";
import { checkLabels } from "../../lib/workflow-presentation";

export function AcceptanceEvidence({ delivery, verification, onViewFile }: { delivery: Delivery; verification?: Verification; onViewFile: (path: string) => void }) {
  const cases = useMemo(() => changedTestCases(delivery.patch), [delivery.patch]);
  const fileCount = new Set(cases.map((entry) => entry.file)).size;
  const checks = verification?.checks ?? [];
  const counts = checks.flatMap((check) => {
    const counts = testCounts(check);
    return counts ? [{ check, counts }] : [];
  });
  const passedChecks = checks.filter((check) => check.status === "passed" && check.exitCode === 0).length;
  const singleCount = counts.length === 1 ? counts[0]!.counts : null;
  const hasError = verification?.status === "failed" || verification?.status === "interrupted";
  const summary = [
    verification && verification.status !== "passed" ? checkLabels[verification.status] : "",
    checks.length ? `${passedChecks} / ${checks.length} 项检查通过` : "",
    singleCount ? `${singleCount.passed} / ${singleCount.passed + singleCount.failed + singleCount.skipped}用例通过` : "",
  ].filter(Boolean).join(" · ");
  return <section className="review-acceptance-evidence" aria-label="测试与验收证据">
    <details className="review-check-logs" data-review-destination="checks" tabIndex={-1} open={hasError}>
      <summary className={hasError ? "text-danger" : undefined}>{summary || "检查记录"}</summary>
      {counts.length ? counts.map(({ check, counts }) => <p className="mt-2 text-sm" key={check.id}>{check.name}：{counts.passed} 项用例通过 · {counts.failed} 项失败 · {counts.skipped} 项跳过</p>) : checks.length ? <p className="mt-2 text-sm text-mute">未提供可汇总的用例数量</p> : null}
      <VerificationDetails result={verification} />
    </details>
    {cases.length > 0 && <>
      <div className="review-section-heading"><h3>本次用例变更</h3><span>{cases.length} 项 · {fileCount} 个文件</span></div>
      <table className="review-test-table"><thead><tr><th>测试用例</th><th>运行结果</th></tr></thead><tbody>{cases.map((entry) => {
        // A name-only test log cannot prove that this changed case ran.
        return <tr key={`${entry.file}:${entry.name}`}><td><span className="review-change-tag">{entry.change}</span><button className="review-test-link" onClick={() => onViewFile(entry.file)}>{entry.name === entry.file ? "测试文件中的变更" : entry.name} ↗</button><small>{entry.file}{entry.line ? `:${entry.line}` : ""}</small></td><td>{entry.change === "删除" ? "已删除" : "未关联结果"}</td></tr>;
      })}</tbody></table>
    </>}
  </section>;
}
