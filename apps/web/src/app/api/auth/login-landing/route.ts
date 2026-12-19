import { NextResponse } from "next/server";

import { loadActor } from "@/modules/access/actor";
import { resolveLoginLandingPath } from "@/modules/auth/login-return";
import { getCurrentSession } from "@/modules/auth/session";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const session = await getCurrentSession(request.headers);
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "请先登录。" } },
      {
        status: 401,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  const next = new URL(request.url).searchParams.get("next");
  const actor = await loadActor(session.user.id);
  return NextResponse.json(
    {
      destination: resolveLoginLandingPath(actor, next ?? undefined),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
