import { describe, expect, it } from "vitest";
import { canOpenPage, canUseTool, decideAccess, type AppPolicy } from "@/lib/permissions";

const figma: AppPolicy = { name: "Figma", risk: "MEDIUM", allStaff: false, departmentIds: ["ENG", "MKT", "SALES"] };
const aws: AppPolicy = { name: "AWS Production", risk: "HIGH", allStaff: false, departmentIds: ["ENG"] };
const jira: AppPolicy = { name: "Jira", risk: "LOW", allStaff: false, departmentIds: ["ENG", "IT"] };
const slack: AppPolicy = { name: "Slack", risk: "LOW", allStaff: true, departmentIds: [] };

describe("decideAccess", () => {
  it("does nothing when the person already has the app", () => {
    expect(decideAccess({ departmentId: "SALES" }, figma, true).kind).toBe("ALREADY_HAS");
  });
  it("refuses apps outside the person's department, whatever the risk", () => {
    expect(decideAccess({ departmentId: "SALES" }, aws, false).kind).toBe("NOT_ELIGIBLE");
    expect(decideAccess({ departmentId: "HR" }, jira, false).kind).toBe("NOT_ELIGIBLE");
  });
  it("grants low-risk apps straight away", () => {
    expect(decideAccess({ departmentId: "ENG" }, jira, false).kind).toBe("AUTO_APPROVE");
    expect(decideAccess({ departmentId: "HR" }, slack, false).kind).toBe("AUTO_APPROVE");
  });
  it("needs the manager for medium risk", () => {
    expect(decideAccess({ departmentId: "SALES" }, figma, false).kind).toBe("NEEDS_MANAGER");
  });
  it("needs manager and IT for high risk", () => {
    expect(decideAccess({ departmentId: "ENG" }, aws, false).kind).toBe("NEEDS_MANAGER_AND_IT");
  });
});

describe("roles", () => {
  it("lets only approvers list approvals", () => {
    expect(canUseTool("EMPLOYEE", "list_pending_approvals")).toBe(false);
    expect(canUseTool("MANAGER", "list_pending_approvals")).toBe(true);
    expect(canUseTool("IT_ADMIN", "list_pending_approvals")).toBe(true);
  });
  it("refuses tools that aren't listed", () => {
    expect(canUseTool("IT_ADMIN", "delete_everything")).toBe(false);
  });
  it("limits pages by role", () => {
    expect(canOpenPage({ role: "EMPLOYEE", orgAdmin: false }, "approvals")).toBe(false);
    expect(canOpenPage({ role: "MANAGER", orgAdmin: false }, "audit")).toBe(false);
    expect(canOpenPage({ role: "IT_ADMIN", orgAdmin: false }, "audit")).toBe(true);
    // Company admin and IT admin are separate: neither gives the other's pages.
    expect(canOpenPage({ role: "IT_ADMIN", orgAdmin: false }, "settings")).toBe(false);
    expect(canOpenPage({ role: "EMPLOYEE", orgAdmin: true }, "settings")).toBe(true);
    expect(canOpenPage({ role: "EMPLOYEE", orgAdmin: true }, "tickets")).toBe(false);
  });
});
