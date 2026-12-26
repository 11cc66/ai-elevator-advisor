"use client";

import { useState } from "react";

export function LogoutButton({
  className = "text-slate-600 hover:text-slate-950 disabled:opacity-50",
}: {
  className?: string;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);

  async function logout() {
    setPending(true);
    setError(false);

    try {
      const response = await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) throw new Error("Sign-out request failed");

      window.location.replace("/login");
    } catch {
      setError(true);
      setPending(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {error ? (
        <p className="text-sm text-red-700" role="alert">退出失败，请重试。</p>
      ) : null}
      <button className={className} disabled={pending} onClick={logout} type="button">
        {pending ? "正在退出…" : "退出登录"}
      </button>
    </div>
  );
}
