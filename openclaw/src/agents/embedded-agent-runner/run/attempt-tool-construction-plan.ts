/**
 * Plans which core, bundle MCP, and bundle LSP tools an attempt should build.
 */
import { TOOL_NAME_SEPARATOR } from "../../agent-bundle-mcp-names.js";
import {
  type CoreToolFactoryFamily,
  type OpenClawCodingToolConstructionPlan,
  listCoreToolFactoryDescriptors,
  resolveCoreToolFactoryFamily,
} from "../../core-tool-factory-descriptors.js";
import { mayMatchGlobWithPrefix } from "../../glob-pattern.js";
import { createRuntimeToolMatcher } from "../../tool-policy-match.js";
import {
  attachToolAllowlistIntersection,
  buildPluginToolGroups,
  expandPolicyWithPluginGroups,
  expandShippedCoreToolPolicyNames,
  expandToolGroups,
  normalizeToolList,
  normalizeToolPolicyName,
  readToolAllowlistIntersection,
} from "../../tool-policy.js";

const ALL_CODING_TOOL_CONSTRUCTION_PLAN: OpenClawCodingToolConstructionPlan = {
  includeBaseCodingTools: true,
  includeShellTools: true,
  includeChannelTools: true,
  includeOpenClawTools: true,
  includePluginTools: true,
};

const NO_CODING_TOOL_CONSTRUCTION_PLAN: OpenClawCodingToolConstructionPlan = {
  includeBaseCodingTools: false,
  includeShellTools: false,
  includeChannelTools: false,
  includeOpenClawTools: false,
  includePluginTools: false,
};

function cloneCodingToolConstructionPlan(
  plan: OpenClawCodingToolConstructionPlan,
): OpenClawCodingToolConstructionPlan {
  return { ...plan };
}

function isBundleMcpAllowlistName(normalized: string): boolean {
  // Bundle MCP tools use the synthetic bundle name or `bundle__tool` separator form.
  return normalized === "bundle-mcp" || normalized.includes(TOOL_NAME_SEPARATOR);
}

function hasWildcardToolAllowlist(toolsAllow: string[]): boolean {
  return toolsAllow.some((entry) => normalizeToolPolicyName(entry) === "*");
}

/**
 * Applies a runtime allowlist to a concrete tool list after expanding tool and
 * plugin groups. Undefined allowlists keep all tools; an explicit empty list
 * intentionally disables all runtime tools.
 */
export function applyEmbeddedAttemptToolsAllow<T extends { name: string }>(
  tools: T[],
  toolsAllow?: string[],
  options?: {
    toolMeta?: (tool: T) => { pluginId: string } | undefined;
  },
): T[] {
  if (!toolsAllow) {
    return tools;
  }
  const restrictions = readToolAllowlistIntersection(toolsAllow) ?? [toolsAllow];
  return restrictions.reduce<T[]>((currentTools, restriction) => {
    if (restriction.length === 0) {
      return [];
    }
    if (hasWildcardToolAllowlist(restriction)) {
      return currentTools;
    }
    if (currentTools.length === 0) {
      return [];
    }
    const pluginGroups = options?.toolMeta
      ? buildPluginToolGroups({ tools: currentTools, toolMeta: options.toolMeta })
      : undefined;
    const policy = pluginGroups
      ? expandPolicyWithPluginGroups({ allow: restriction }, pluginGroups)
      : { allow: expandShippedCoreToolPolicyNames(restriction) };
    const matches = createRuntimeToolMatcher(policy?.allow);
    return currentTools.filter((tool) => matches(tool.name));
  }, tools);
}

/**
 * Engine-owned bundled capabilities that are not user-installed plugins. The
 * installed-plugin directory this filter is built from never lists them, so
 * leaving them inside the plugin dimension would make the filter one-way:
 * naming any plugin would drop every bundled MCP/LSP tool for the turn, and no
 * filter entry could ever name them back. They are treated as owned by nobody
 * and always survive.
 *
 * If MCP/LSP tools ever become selectable through this dimension, this
 * exemption has to go with it.
 */
const PLUGIN_FILTER_EXEMPT_PLUGIN_IDS: ReadonlySet<string> = new Set(["bundle-mcp", "bundle-lsp"]);

/**
 * Applies the turn's plugin filter to a concrete tool list: plugin-owned tools
 * whose registration names a plugin outside the filter are dropped, everything
 * else survives.
 *
 * This is deliberately NOT a second `applyEmbeddedAttemptToolsAllow`. A
 * `toolsAllow` entry is evaluated against the whole tool surface, so asking it
 * for "just this plugin" also removes every core tool the caller forgot to
 * enumerate (the runtime says so itself: "Allowlist contains only plugin
 * entries; core tools will not be available."). Here the plugin dimension is
 * additive: a tool with no plugin ownership metadata — a core tool, or a
 * wrapper that dropped its metadata — is never narrowed by this filter, and
 * neither are the exempt bundled capabilities above. The caller therefore
 * cannot break the core surface, or lose MCP/LSP tools, by naming a plugin.
 *
 * Follows the skillFilter two-way contract: `undefined` leaves every plugin
 * tool in place (the caller has no plugin opinion for this turn), while an
 * explicit empty list keeps none of them (the caller means "no plugins").
 */
export function applyEmbeddedAttemptPluginFilter<T extends { name: string }>(
  tools: T[],
  pluginFilter?: readonly string[],
  options?: {
    toolMeta?: (tool: T) => { pluginId: string } | undefined;
  },
): T[] {
  if (pluginFilter === undefined) {
    return tools;
  }
  const toolMeta = options?.toolMeta;
  if (!toolMeta) {
    return tools;
  }
  const allowed = new Set(
    pluginFilter.map((entry) => normalizeToolPolicyName(entry)).filter((entry) => entry.length > 0),
  );
  return tools.filter((tool) => {
    const meta = toolMeta(tool);
    // No plugin ownership: a core tool, or a wrapper that dropped its
    // metadata. Outside the plugin dimension this filter governs.
    if (!meta) {
      return true;
    }
    const pluginId = normalizeToolPolicyName(meta.pluginId);
    if (!pluginId) {
      return true;
    }
    // Bundled MCP/LSP capabilities carry plugin ownership on paper but are
    // never in the filter's candidate list; keep them out of the one-way trap.
    if (PLUGIN_FILTER_EXEMPT_PLUGIN_IDS.has(pluginId)) {
      return true;
    }
    return allowed.has(pluginId);
  });
}

/**
 * Adds host-required tools to a narrowed runtime allowlist. Wildcard and
 * undefined allowlists already cover every required tool.
 */
export function mergeForcedEmbeddedAttemptToolsAllow(
  toolsAllow: string[] | undefined,
  params: { forceMessageTool?: boolean; forceToolNames?: readonly string[] },
): string[] | undefined {
  if (toolsAllow === undefined || hasWildcardToolAllowlist(toolsAllow)) {
    return toolsAllow;
  }
  const required = [
    ...(params.forceMessageTool ? ["message"] : []),
    ...(params.forceToolNames ?? []),
  ];
  if (required.length === 0) {
    return toolsAllow;
  }
  const normalized = new Set(toolsAllow.map((entry) => normalizeToolPolicyName(entry)));
  const missing = required.filter((name) => !normalized.has(normalizeToolPolicyName(name)));
  if (missing.length === 0) {
    return toolsAllow;
  }
  const restrictions = readToolAllowlistIntersection(toolsAllow);
  const merged = [...toolsAllow, ...missing];
  return restrictions
    ? attachToolAllowlistIntersection(
        merged,
        restrictions.map((restriction) => restriction.concat(missing)),
      )
    : merged;
}

function resolveCodingToolConstructionPlanForAllowlist(
  toolsAllow?: string[],
): OpenClawCodingToolConstructionPlan {
  if (!toolsAllow) {
    return cloneCodingToolConstructionPlan(ALL_CODING_TOOL_CONSTRUCTION_PLAN);
  }
  const restrictions = readToolAllowlistIntersection(toolsAllow);
  if (!restrictions && toolsAllow.length === 0) {
    return cloneCodingToolConstructionPlan(NO_CODING_TOOL_CONSTRUCTION_PLAN);
  }
  if (!restrictions && hasWildcardToolAllowlist(toolsAllow)) {
    return cloneCodingToolConstructionPlan(ALL_CODING_TOOL_CONSTRUCTION_PLAN);
  }
  const constructionEntries = restrictions?.flat() ?? toolsAllow;
  const expanded = expandToolGroups(expandShippedCoreToolPolicyNames(constructionEntries));
  const normalized = normalizeToolList(expanded);
  // Construction must not select a shell factory only through write -> apply_patch.
  const constructionMatchers = (restrictions ?? [toolsAllow]).map((restriction) =>
    createRuntimeToolMatcher(expandShippedCoreToolPolicyNames(restriction), false),
  );
  // Construct every family containing a tool that the final runtime policy can retain.
  // Otherwise a valid glob can survive filtering after its factory was never run.
  const coreFamilies = new Set<CoreToolFactoryFamily>(
    listCoreToolFactoryDescriptors()
      .filter(({ name }) => constructionMatchers.every((matches) => matches(name)))
      .map(({ family }) => family),
  );
  let includePluginTools = false;
  for (const name of normalized) {
    const family = resolveCoreToolFactoryFamily(name);
    if (family) {
      continue;
    }
    // Plugin ids/tool names are not known to the local factory catalog.
    if (!isBundleMcpAllowlistName(name)) {
      includePluginTools = true;
    }
  }
  const includeBaseCodingTools = coreFamilies.has("base-coding");
  const includeShellTools = coreFamilies.has("shell");
  const includeOpenClawTools = coreFamilies.has("openclaw");
  // Channel delivery tools are constructed through plugin-capable runtime setup.
  const includeChannelTools = includePluginTools;

  return {
    includeBaseCodingTools,
    includeShellTools,
    includeChannelTools,
    includeOpenClawTools,
    includePluginTools,
  };
}

/**
 * Decides which tool families need to be constructed for an embedded attempt.
 * This keeps allowlisted plugin/channel tools available without forcing every
 * local core tool factory to run for narrow plugin-only configurations.
 */
export function resolveEmbeddedAttemptToolConstructionPlan(params: {
  disableTools?: boolean;
  isRawModelRun?: boolean;
  toolsEnabled?: boolean;
  toolsAllow?: string[];
  forceMessageTool?: boolean;
}): {
  constructTools: boolean;
  includeCoreTools: boolean;
  runtimeToolAllowlist?: string[];
  codingToolConstructionPlan: OpenClawCodingToolConstructionPlan;
} {
  // Model capability is authoritative: forced delivery cannot materialize a
  // tool the selected model cannot call.
  if (
    params.disableTools === true ||
    params.isRawModelRun === true ||
    params.toolsEnabled === false
  ) {
    return {
      constructTools: false,
      includeCoreTools: false,
      codingToolConstructionPlan: cloneCodingToolConstructionPlan(NO_CODING_TOOL_CONSTRUCTION_PLAN),
    };
  }
  const toolsAllow = mergeForcedEmbeddedAttemptToolsAllow(params.toolsAllow, {
    forceMessageTool: params.forceMessageTool,
  });
  const codingToolConstructionPlan = resolveCodingToolConstructionPlanForAllowlist(toolsAllow);
  const includeCoreTools =
    codingToolConstructionPlan.includeBaseCodingTools ||
    codingToolConstructionPlan.includeShellTools ||
    codingToolConstructionPlan.includeOpenClawTools;
  const constructTools =
    includeCoreTools ||
    codingToolConstructionPlan.includeChannelTools ||
    codingToolConstructionPlan.includePluginTools;

  return {
    constructTools,
    includeCoreTools,
    ...(toolsAllow ? { runtimeToolAllowlist: toolsAllow } : {}),
    codingToolConstructionPlan,
  };
}

function shouldCreateBundleRuntimeForAttempt(
  params: {
    toolsEnabled: boolean;
    disableTools?: boolean;
    toolsAllow?: string[];
  },
  matchesAllowlist: (normalizedToolNames: string[]) => boolean,
): boolean {
  if (!params.toolsEnabled || params.disableTools === true) {
    return false;
  }
  if (!params.toolsAllow) {
    return true;
  }
  if (params.toolsAllow.length === 0) {
    return false;
  }
  if (hasWildcardToolAllowlist(params.toolsAllow)) {
    return true;
  }
  return matchesAllowlist(params.toolsAllow.map(normalizeToolPolicyName));
}

/**
 * Decides whether the bundled MCP runtime is needed for this attempt. Bundle
 * runtime creation follows explicit bundle/plugin names or globs that can reach
 * a configured server namespace. Final tool policy remains authoritative.
 */
export function shouldCreateBundleMcpRuntimeForAttempt(params: {
  toolsEnabled: boolean;
  disableTools?: boolean;
  toolsAllow?: string[];
  resolveConfiguredMcpNamespaces?: () => string[];
}): boolean {
  return shouldCreateBundleRuntimeForAttempt(params, (names) => {
    if (names.some((name) => isBundleMcpAllowlistName(name) || name === "group:plugins")) {
      return true;
    }
    // Discovery can start all enabled static servers, even if a later glob
    // constraint matches no tool. Only final full-name policy grants tools.
    const globs = names.filter((name) => name.includes("*"));
    return (
      globs.length > 0 &&
      (params.resolveConfiguredMcpNamespaces?.() ?? []).some((namespace) =>
        globs.some((glob) => mayMatchGlobWithPrefix(glob, namespace.toLowerCase())),
      )
    );
  });
}

/**
 * Decides whether the bundled LSP runtime is needed for this attempt. LSP tools
 * are enabled by default/wildcard and by allowlist entries with the `lsp_`
 * prefix.
 */
export function shouldCreateBundleLspRuntimeForAttempt(params: {
  toolsEnabled: boolean;
  disableTools?: boolean;
  toolsAllow?: string[];
}): boolean {
  return shouldCreateBundleRuntimeForAttempt(params, (names) =>
    names.some((name) => name.startsWith("lsp_")),
  );
}
