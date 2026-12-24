import { z } from "zod";
import { defineTool } from "../types";

export const getMyProfile = defineTool({
  name: "get_my_profile",
  description: "Get the signed-in employee's name, title, role, department, manager and location.",
  input: z.object({}),
  async run(_input, { user }) {
    return {
      outcome: "SUCCESS",
      message: `${user.name}, ${user.title} in ${user.department.name}. Manager: ${user.manager?.name ?? "none"}.`,
      data: { name: user.name, email: user.email, title: user.title, role: user.role, department: user.department.name, manager: user.manager?.name ?? null, location: user.location },
    };
  },
});
