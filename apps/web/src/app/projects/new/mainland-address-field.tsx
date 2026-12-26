"use client";

import { useRef, useState } from "react";

type Division = [code: string, name: string, children?: Division[]];

const snapshotUrl = "/address-data/mainland-20260403.json";

function levelLabel(code: string): string {
  if (code.length === 2) return "省份 / 直辖市 / 自治区";
  if (code.length === 4) return "城市 / 地区";
  if (code.length === 6) return "区县";
  return "街道 / 乡镇";
}

function formatRegion(path: Division[]): string {
  return path.map(([, name]) => name).join(" ");
}

export function MainlandAddressField({ disabled }: { disabled: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [divisions, setDivisions] = useState<Division[]>([]);
  const [selected, setSelected] = useState<Division[]>([]);
  const [draft, setDraft] = useState<Division[]>([]);
  const [detail, setDetail] = useState("");
  const [manual, setManual] = useState(false);
  const [manualAddress, setManualAddress] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);

  const current = draft.at(-1);
  const options = current ? (current[2] ?? []) : divisions;
  const visibleOptions = options.filter(([, name]) => name.includes(search.trim()));
  const hasFinished = current !== undefined && options.length === 0;
  const canUseParent = current !== undefined && current[0].length >= 4;
  const region = formatRegion(selected);
  const address = manual ? manualAddress : region ? [region, detail.trim()].filter(Boolean).join(" ") : "";

  async function loadDivisions() {
    if (divisions.length > 0 || loading) return;
    setLoading(true);
    setLoadError(false);
    try {
      const response = await fetch(snapshotUrl);
      if (!response.ok) throw new Error("Unable to load divisions");
      setDivisions(await response.json() as Division[]);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }

  function open() {
    setDraft(selected);
    setSearch("");
    dialog.current?.showModal();
    void loadDivisions();
  }

  function updateDraft(next: Division[]) {
    setDraft(next);
    setSearch("");
    heading.current?.focus();
  }

  function switchToManual() {
    setManualAddress((previous) => previous || [formatRegion(draft.length ? draft : selected), detail.trim()].filter(Boolean).join(" "));
    setManual(true);
    dialog.current?.close();
  }

  return (
    <fieldset className="min-w-0 space-y-3" disabled={disabled}>
      <legend className="text-sm font-medium">楼栋所在地址</legend>
      {manual ? (
        <label className="block space-y-2 text-sm">
          <span>手动填写完整地址</span>
          <input
            className="admin-input"
            value={manualAddress}
            onChange={(event) => setManualAddress(event.target.value)}
            maxLength={300}
          />
        </label>
      ) : (
        <>
          <button
            className="admin-input flex min-h-11 w-full items-center justify-between gap-3 text-left"
            type="button"
            onClick={open}
          >
            <span>{region || "选择所在地区"}</span>
            <span className="shrink-0 text-sm text-cyan-800">{region ? "修改" : "选择"}</span>
          </button>
          <label className="block space-y-2 text-sm">
            <span>详细地址（选填）</span>
            <input
              className="admin-input"
              value={detail}
              onChange={(event) => setDetail(event.target.value)}
              placeholder="例如：小区、路名或门牌号"
              maxLength={200}
            />
          </label>
        </>
      )}
      <button
        className="text-sm font-medium text-cyan-900 underline underline-offset-4"
        type="button"
        onClick={manual ? () => setManual(false) : switchToManual}
      >
        {manual ? "改为选择地区" : "列表里找不到？手动填写"}
      </button>
      <input type="hidden" name="address" value={address} />

      <dialog
        ref={dialog}
        aria-labelledby="mainland-address-heading"
        className="fixed inset-x-0 bottom-0 top-auto m-0 max-h-[85dvh] w-full max-w-none overflow-y-auto rounded-t-3xl bg-white p-5 text-slate-950 shadow-xl backdrop:bg-slate-900/50 sm:inset-0 sm:m-auto sm:max-w-xl sm:rounded-3xl sm:p-6"
      >
        <div className="flex items-start justify-between gap-4">
          <h2
            id="mainland-address-heading"
            ref={heading}
            tabIndex={-1}
            className="text-xl font-semibold"
          >
            {hasFinished ? "确认所在地区" : `选择${options[0] ? levelLabel(options[0][0]) : "所在地区"}`}
          </h2>
          <button
            className="min-h-10 shrink-0 px-2 text-sm font-medium text-cyan-900"
            type="button"
            onClick={() => dialog.current?.close()}
          >
            关闭
          </button>
        </div>

        {draft.length > 0 ? (
          <nav aria-label="已选地区" className="mt-3 flex flex-wrap gap-2">
            {draft.map(([code, name], index) => (
              <button
                key={code}
                className="rounded-full bg-cyan-50 px-3 py-2 text-sm text-cyan-900"
                type="button"
                aria-label={`重选${levelLabel(code)}，当前${name}`}
                onClick={() => updateDraft(draft.slice(0, index))}
              >
                {name}
              </button>
            ))}
          </nav>
        ) : null}

        {loading ? <p className="mt-4 text-sm text-slate-600" role="status">正在加载地区…</p> : null}
        {loadError ? (
          <div className="mt-4 space-y-2">
            <p className="text-sm text-red-700" role="alert">暂时无法读取地区列表。</p>
            <button className="admin-button-secondary" type="button" onClick={() => void loadDivisions()}>重新加载</button>
          </div>
        ) : null}

        {!hasFinished && options.length > 0 ? (
          <>
            <label className="mt-4 block space-y-2 text-sm">
              <span>搜索当前级地区</span>
              <input
                className="admin-input"
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
              />
            </label>
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {visibleOptions.map((option) => (
                <button
                  key={option[0]}
                  className="min-h-11 rounded-xl border border-slate-200 px-2 py-2 text-sm text-slate-800 hover:border-cyan-500 hover:bg-cyan-50 focus-visible:outline-2 focus-visible:outline-cyan-700"
                  type="button"
                  onClick={() => updateDraft([...draft, option])}
                >
                  {option[1]}
                </button>
              ))}
            </div>
            {visibleOptions.length === 0 ? (
              <p className="mt-3 text-sm text-slate-700" role="status">没有找到符合条件的地区，可以修改搜索或手动填写。</p>
            ) : null}
          </>
        ) : null}

        <div className="mt-5 flex flex-wrap items-center gap-3">
          {canUseParent ? (
            <button
              className={hasFinished ? "admin-button" : "admin-button-secondary"}
              type="button"
              onClick={() => {
                setSelected(draft);
                dialog.current?.close();
              }}
            >
              {hasFinished ? "确认地区" : "先选到这里"}
            </button>
          ) : null}
          <button className="text-sm text-cyan-900 underline underline-offset-4" type="button" onClick={switchToManual}>
            手动填写地址
          </button>
        </div>
      </dialog>
    </fieldset>
  );
}
