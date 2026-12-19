import { beforeEach, describe, expect, it, vi } from "vitest";

const limitedActor = {
  userId: "limited-user",
  globalPermissions: new Set<string>(),
  projectPermissions: new Map<string, Set<string>>(),
};

vi.mock("../src/modules/auth/api-session", () => ({
  requireApiActor: vi.fn(async () => ({
    actor: limitedActor,
    session: {
      user: { id: "limited-user" },
      session: { id: "session-id" },
    },
  })),
}));

vi.mock("../src/server/env", () => ({
  readWebEnv: () => ({
    BETTER_AUTH_URL: "http://localhost",
  }),
}));

import { GET as getCustomers } from "../src/app/api/admin/customers/route";
import { GET as getProject } from "../src/app/api/admin/projects/[projectId]/route";
import {
  DELETE as deleteProjectReviewer,
  POST as postProjectReviewer,
} from "../src/app/api/admin/projects/[projectId]/reviewers/route";
import { POST as postQuoteReview } from "../src/app/api/admin/quote-reviews/[versionId]/route";
import { POST as postQuotePublish } from "../src/app/api/admin/sales/[handoffId]/quote/publish/route";
import { POST as postQuoteResponse } from "../src/app/api/projects/[projectId]/quote-responses/route";
import { POST as postSalesFollowUp } from "../src/app/api/admin/sales/[handoffId]/notes/route";
import { POST as postSurveyProposal } from "../src/app/api/admin/sales/[handoffId]/survey-appointments/route";
import { POST as postSurveyAttendance } from "../src/app/api/admin/sales/[handoffId]/survey-attendance/route";
import { POST as postChecklistAdd } from "../src/app/api/admin/sales/[handoffId]/survey-attendance/[attendanceId]/checklist-items/route";
import { POST as postChecklistReceived } from "../src/app/api/admin/sales/[handoffId]/survey-attendance/[attendanceId]/checklist-items/[itemId]/received/route";
import { POST as postSurveyDocumentReview } from "../src/app/api/admin/survey-document-reviews/[submissionId]/route";
import { POST as postSurveyDocumentSubmit } from "../src/app/api/admin/sales/[handoffId]/survey-attendance/[attendanceId]/document-review/route";
import { POST as postSurveyResponse } from "../src/app/api/projects/[projectId]/survey-appointments/[appointmentId]/responses/route";

describe("server route authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 403 when the actor lacks a global permission", async () => {
    const response = await getCustomers(
      new Request("http://localhost/api/admin/customers"),
    );
    const body = (await response.json()) as {
      error: { code: string };
    };

    expect(response.status).toBe(403);
    expect(body.error.code).toBe("FORBIDDEN");
  });

  it("returns 403 for a project outside the actor scope", async () => {
    const response = await getProject(
      new Request(
        "http://localhost/api/admin/projects/project-denied",
      ),
      {
        params: Promise.resolve({ projectId: "project-denied" }),
      },
    );
    const body = (await response.json()) as {
      error: { code: string };
    };

    expect(response.status).toBe(403);
    expect(body.error.code).toBe("PROJECT_ACCESS_DENIED");
  });

  it("rejects project reviewer assignment without global project.manage", async () => {
    const response = await postProjectReviewer(
      new Request(
        "http://localhost/api/admin/projects/project-1/reviewers",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://localhost",
          },
          body: JSON.stringify({
            reviewerRole: "QUOTE_REVIEWER",
            userId: "user-1",
          }),
        },
      ),
      { params: Promise.resolve({ projectId: "project-1" }) },
    );
    const body = (await response.json()) as {
      error: { code: string };
    };
    expect(response.status).toBe(403);
    expect(body.error.code).toBe("FORBIDDEN");
  });

  it("rejects project reviewer revocation without global project.manage", async () => {
    const response = await deleteProjectReviewer(
      new Request(
        "http://localhost/api/admin/projects/project-1/reviewers",
        {
          method: "DELETE",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://localhost",
          },
          body: JSON.stringify({
            reviewerRole: "SURVEY_REVIEWER",
            userId: "user-1",
          }),
        },
      ),
      { params: Promise.resolve({ projectId: "project-1" }) },
    );
    const body = (await response.json()) as {
      error: { code: string };
    };
    expect(response.status).toBe(403);
    expect(body.error.code).toBe("FORBIDDEN");
  });

  it("rejects quote review before invoking the command without quote.review", async () => {
    const response = await postQuoteReview(
      new Request(
        "http://localhost/api/admin/quote-reviews/version-1",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://localhost",
          },
          body: JSON.stringify({
            projectId: "project-denied",
            versionId: "version-1",
            decision: "APPROVED",
          }),
        },
      ),
      {
        params: Promise.resolve({ versionId: "version-1" }),
      },
    );
    const body = (await response.json()) as {
      error: { code: string };
    };

    expect(response.status).toBe(403);
    expect(body.error.code).toBe("PROJECT_ACCESS_DENIED");
  });

  it("rejects quote publication without project sales.manage", async () => {
    const response = await postQuotePublish(
      new Request(
        "http://localhost/api/admin/sales/handoff-1/quote/publish",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://localhost",
          },
          body: JSON.stringify({
            projectId: "project-denied",
            handoffId: "handoff-1",
            versionId: "version-1",
            validUntil: "2026-12-31T15:59:59.000Z",
          }),
        },
      ),
      {
        params: Promise.resolve({ handoffId: "handoff-1" }),
      },
    );
    const body = (await response.json()) as {
      error: { code: string };
    };

    expect(response.status).toBe(403);
    expect(body.error.code).toBe("PROJECT_ACCESS_DENIED");
  });

  it("rejects customer quote response without project access", async () => {
    const response = await postQuoteResponse(
      new Request(
        "http://localhost/api/projects/project-denied/quote-responses",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://localhost",
          },
          body: JSON.stringify({
            projectId: "project-denied",
            publicationId: "publication-1",
            responseType: "INTERESTED",
          }),
        },
      ),
      {
        params: Promise.resolve({ projectId: "project-denied" }),
      },
    );
    const body = (await response.json()) as {
      error: { code: string };
    };

    expect(response.status).toBe(403);
    expect(body.error.code).toBe("PROJECT_ACCESS_DENIED");
  });

  it("rejects bound quote response follow-up without sales access", async () => {
    const response = await postSalesFollowUp(
      new Request(
        "http://localhost/api/admin/sales/handoff-1/notes",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://localhost",
          },
          body: JSON.stringify({
            projectId: "project-denied",
            status: "IN_FOLLOW_UP",
            contactStatus: "已联系",
            note: "内部跟进结果",
            quoteResponseId: "response-1",
            quotePublicationId: "publication-1",
          }),
        },
      ),
      {
        params: Promise.resolve({ handoffId: "handoff-1" }),
      },
    );
    const body = (await response.json()) as {
      error: { code: string };
    };

    expect(response.status).toBe(403);
    expect(body.error.code).toBe("SALES_ACCESS_DENIED");
  });

  it("rejects survey appointment proposal without sales access", async () => {
    const response = await postSurveyProposal(
      new Request(
        "http://localhost/api/admin/sales/handoff-1/survey-appointments",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://localhost",
          },
          body: JSON.stringify({
            projectId: "project-denied",
            handoffId: "handoff-1",
            proposedAt: "2026-12-10T01:30:00.000Z",
          }),
        },
      ),
      { params: Promise.resolve({ handoffId: "handoff-1" }) },
    );
    const body = (await response.json()) as {
      error: { code: string };
    };
    expect(response.status).toBe(403);
    expect(body.error.code).toBe("PROJECT_ACCESS_DENIED");
  });

  it("rejects survey appointment response without customer project access", async () => {
    const response = await postSurveyResponse(
      new Request(
        "http://localhost/api/projects/project-denied/survey-appointments/appointment-1/responses",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://localhost",
          },
          body: JSON.stringify({
            projectId: "project-denied",
            appointmentId: "appointment-1",
            action: "CONFIRM",
          }),
        },
      ),
      {
        params: Promise.resolve({
          projectId: "project-denied",
          appointmentId: "appointment-1",
        }),
      },
    );
    const body = (await response.json()) as {
      error: { code: string };
    };
    expect(response.status).toBe(403);
    expect(body.error.code).toBe("PROJECT_ACCESS_DENIED");
  });

  it("rejects survey attendance without sales access", async () => {
    const response = await postSurveyAttendance(
      new Request(
        "http://localhost/api/admin/sales/handoff-1/survey-attendance",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://localhost",
          },
          body: JSON.stringify({
            projectId: "project-denied",
            handoffId: "handoff-1",
            appointmentId: "appointment-1",
            arrivedAt: "2026-12-01T08:00:00.000Z",
            pendingMaterials: "DEMO_MOCK 待补资料",
            nextStep: "DEMO_MOCK 下一步",
          }),
        },
      ),
      { params: Promise.resolve({ handoffId: "handoff-1" }) },
    );
    const body = (await response.json()) as {
      error: { code: string };
    };
    expect(response.status).toBe(403);
    expect(body.error.code).toBe("PROJECT_ACCESS_DENIED");
  });

  it("rejects survey checklist changes without sales access", async () => {
    const addResponse = await postChecklistAdd(
      new Request(
        "http://localhost/api/admin/sales/handoff-1/survey-attendance/attendance-1/checklist-items",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://localhost",
          },
          body: JSON.stringify({
            projectId: "project-denied",
            handoffId: "handoff-1",
            attendanceId: "attendance-1",
            label: "DEMO_MOCK 待补资料",
          }),
        },
      ),
      {
        params: Promise.resolve({
          handoffId: "handoff-1",
          attendanceId: "attendance-1",
        }),
      },
    );
    expect(addResponse.status).toBe(403);

    const receiveResponse = await postChecklistReceived(
      new Request(
        "http://localhost/api/admin/sales/handoff-1/survey-attendance/attendance-1/checklist-items/item-1/received",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://localhost",
          },
          body: JSON.stringify({
            projectId: "project-denied",
            handoffId: "handoff-1",
            attendanceId: "attendance-1",
            itemId: "item-1",
          }),
        },
      ),
      {
        params: Promise.resolve({
          handoffId: "handoff-1",
          attendanceId: "attendance-1",
          itemId: "item-1",
        }),
      },
    );
    expect(receiveResponse.status).toBe(403);
  });

  it("rejects survey document submission without sales access", async () => {
    const response = await postSurveyDocumentSubmit(
      new Request(
        "http://localhost/api/admin/sales/handoff-1/survey-attendance/attendance-1/document-review",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://localhost",
          },
          body: JSON.stringify({
            projectId: "project-denied",
            handoffId: "handoff-1",
            attendanceId: "attendance-1",
          }),
        },
      ),
      {
        params: Promise.resolve({
          handoffId: "handoff-1",
          attendanceId: "attendance-1",
        }),
      },
    );
    const body = (await response.json()) as {
      error: { code: string };
    };
    expect(response.status).toBe(403);
    expect(body.error.code).toBe("PROJECT_ACCESS_DENIED");
  });

  it("rejects survey document review without survey.review", async () => {
    const response = await postSurveyDocumentReview(
      new Request(
        "http://localhost/api/admin/survey-document-reviews/submission-1",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://localhost",
          },
          body: JSON.stringify({
            projectId: "project-denied",
            submissionId: "submission-1",
            decision: "CONFIRMED",
          }),
        },
      ),
      {
        params: Promise.resolve({ submissionId: "submission-1" }),
      },
    );
    const body = (await response.json()) as {
      error: { code: string };
    };
    expect(response.status).toBe(403);
    expect(body.error.code).toBe("PROJECT_ACCESS_DENIED");
  });
});
