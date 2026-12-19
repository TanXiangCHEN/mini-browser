/** Registry descriptors for P2 read-only workspace tools. */
import { P2_WORKSPACE_TOOL_DEFS } from "../../aichat/p2-tool-definitions.mjs";

const HANDLERS = {
  workspace_glob: (service, args) => service.glob(args),
  workspace_grep: (service, args) => service.grep(args),
  workspace_read_lines: (service, args) => service.readLines(args),
  workspace_tree: (service, args) => service.tree(args),
};

export function createWorkspaceReadDescriptors({ service } = {}) {
  if (!service) throw new Error("workspace descriptors 需要 service");
  return P2_WORKSPACE_TOOL_DEFS.map((modelDefinition) => {
    const fn = modelDefinition.function;
    return {
      definition: {
        name: fn.name,
        description: fn.description,
        parameters: fn.parameters,
        effects: ["fs.read"],
        risk: "read",
      },
      modelDefinition,
      handler: async (args) => HANDLERS[fn.name](service, args),
      project: (result) => result,
      policyHint: (args) =>
        fn.name === "workspace_read_lines" ? { readPaths: [String(args.path || "")] } : {},
      approvalMode: "none",
    };
  });
}
