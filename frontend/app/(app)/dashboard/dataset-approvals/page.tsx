"use client";

import { useCallback, useEffect, useState } from "react";
import { getSession } from "next-auth/react";

import { useAuth } from "@/components/providers/auth-provider";
import { API_BASE_URL } from "@/lib/constants";

type Dataset = {
  id: string;
  name: string;
  totalRecords: number;
  totalRewardSOL: number;
  contributorRewardBps: number;
  approvalStatus: string;
  rewardPolicyVersion: string;
  totalRewardLamports?: string | null;
  contributorPoolLamports?: string | null;
  validatorPoolLamports?: string | null;
  budgetAuthorizedLamports?: string | null;
  budgetAuthorizedContributorLamports?: string | null;
  budgetAuthorizedValidatorLamports?: string | null;
  _count?: { tasks: number };
  createdAt: string;
  createdBy?: { firstName?: string; lastName?: string; email?: string };
};

export default function DatasetApprovalsPage() {
  const { accessToken, user } = useAuth();
  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [budgets, setBudgets] = useState<Record<string, string>>({});
  const [splits, setSplits] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState("");

  const request = useCallback(async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const session = await getSession();
    const token = session?.accessToken ?? accessToken;
    if (!token) throw new Error("Sign in again before reviewing datasets.");
    const response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...(init?.headers ?? {}),
      },
    });
    const payload = await response.json() as { success: boolean; message: string; data?: T };
    if (!response.ok || !payload.success) throw new Error(payload.message || "Request failed");
    return payload.data as T;
  }, [accessToken]);

  const load = useCallback(async () => {
    setLoading(true);
    setFeedback("");
    try {
      const data = await request<{ datasets: Dataset[] }>("/datasets?limit=100");
      setDatasets(data.datasets ?? []);
      setBudgets((current) => Object.fromEntries((data.datasets ?? []).map((dataset) => [dataset.id, current[dataset.id] ?? String(dataset.totalRewardSOL)])));
      setSplits((current) => Object.fromEntries((data.datasets ?? []).map((dataset) => [dataset.id, current[dataset.id] ?? String(dataset.contributorRewardBps ?? 8000)])));
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Could not load dataset approvals.");
    } finally {
      setLoading(false);
    }
  }, [request]);

  useEffect(() => {
    if (user?.role === "admin") void load();
  }, [load, user?.role]);

  const decide = async (dataset: Dataset, action: "approve" | "reject") => {
    setLoading(true);
    setFeedback("");
    try {
      await request(`/datasets/${dataset.id}/approval`, {
        method: "POST",
        body: JSON.stringify({
          action,
          ...(action === "approve" ? {
            totalRewardSOL: budgets[dataset.id] ?? String(dataset.totalRewardSOL),
            contributorRewardBps: Number(splits[dataset.id] ?? dataset.contributorRewardBps ?? 8000),
          } : {}),
        }),
      });
      setFeedback(action === "approve" ? "Dataset budget authorized. This does not deposit or reserve SOL." : "Dataset rejected.");
      await load();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Could not update dataset approval.");
    } finally {
      setLoading(false);
    }
  };

  if (user?.role !== "admin") return <article className="card rounded-[1.75rem] p-6 text-sm text-red-700">This page is only available for admins.</article>;

  const needsApproval = (dataset: Dataset) => {
    if (dataset.approvalStatus === "pending") return true;
    if (dataset.approvalStatus !== "approved" || dataset.rewardPolicyVersion !== "split_80_20_v1" || (dataset._count?.tasks ?? 0) > 0) return false;
    return dataset.totalRewardLamports !== dataset.budgetAuthorizedLamports ||
      dataset.contributorPoolLamports !== dataset.budgetAuthorizedContributorLamports ||
      dataset.validatorPoolLamports !== dataset.budgetAuthorizedValidatorLamports;
  };
  const pending = datasets.filter(needsApproval);
  return (
    <section className="space-y-6">
      <article className="card rounded-[1.75rem] p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="eyebrow text-xs text-muted">Admin review</p>
            <h1 className="mt-1 font-mono text-3xl font-semibold">Dataset approvals</h1>
            <p className="mt-2 text-sm text-muted">Authorize a budget and reward split before a validator-created dataset can publish. Authorization does not mean funds have been deposited.</p>
          </div>
          <button className="btn-secondary" disabled={loading} onClick={() => void load()} type="button">Refresh</button>
        </div>
      </article>
      {feedback ? <article className="card rounded-[1.75rem] p-4 text-sm">{feedback}</article> : null}
      {pending.map((dataset) => (
        <article className="card rounded-[1.75rem] p-6" key={dataset.id}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-mono text-xl font-semibold">{dataset.name}</h2>
              <p className="mt-1 text-sm text-muted">Owner: {dataset.createdBy?.firstName} {dataset.createdBy?.lastName} ({dataset.createdBy?.email})</p>
              <p className="mt-1 text-xs text-muted">{dataset.totalRecords} records · {dataset.id}</p>
            </div>
            <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-900">{dataset.approvalStatus === "pending" ? "Pending approval" : "Fresh approval required"}</span>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="text-xs text-muted">Authorized total budget (SOL)
              <input className="field mt-1" min="0" onChange={(event) => setBudgets({ ...budgets, [dataset.id]: event.target.value })} step="0.000000001" type="number" value={budgets[dataset.id] ?? dataset.totalRewardSOL} />
            </label>
            <label className="text-xs text-muted">Contributor pool (%)
              <input className="field mt-1" min="0" max="100" onChange={(event) => setSplits({ ...splits, [dataset.id]: String(Math.round(Number(event.target.value) * 100)) })} step="1" type="number" value={Number(splits[dataset.id] ?? dataset.contributorRewardBps ?? 8000) / 100} />
            </label>
          </div>
          <p className="mt-2 text-xs text-muted">Validator pool: {100 - Number(splits[dataset.id] ?? dataset.contributorRewardBps ?? 8000) / 100}%. Payouts are capped at this total budget; unused allocations stay unspent.</p>
          <div className="mt-4 flex gap-2">
            <button className="btn-primary" disabled={loading} onClick={() => void decide(dataset, "approve")} type="button">Approve budget</button>
            <button className="btn-secondary" disabled={loading} onClick={() => void decide(dataset, "reject")} type="button">Reject</button>
          </div>
        </article>
      ))}
      {!pending.length && !feedback ? <article className="card rounded-[1.75rem] p-6 text-sm text-muted">No datasets are waiting for approval.</article> : null}
    </section>
  );
}
