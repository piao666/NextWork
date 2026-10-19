# Avoid Gateway Restart on Model Switching ‚Ä?Design

## Overview

Eliminate OpenClaw gateway process restarts when users switch between Â•óÈ§êÊ®°Âûã (NextClaw-server) and Ëá™ÂÆö‰πâÊ®°Âû?(custom providers), or between different custom providers with different apiKeys.

## Problem

When switching models across provider types, the gateway process is killed and restarted:

```
User switches model
  ‚Ü?store:set('app_config')
  ‚Ü?syncOpenClawConfig({ restartGatewayIfRunning: false })
  ‚Ü?collectSecretEnvVars() returns new LOBSTER_PROVIDER_API_KEY value
  ‚Ü?secretEnvVarsChanged = true
  ‚Ü?stopGateway() + startGateway()  ‚Ü?user-visible disruption
```

Root cause: a single `LOBSTER_PROVIDER_API_KEY` env var holds the active provider's apiKey. Switching providers changes this value, and env vars are fixed at process spawn time ‚Ä?forcing a restart.

## Design

### Approach: Per-Provider Env Vars

Pre-register ALL configured provider apiKeys as separate env vars at gateway startup. Each provider in `openclaw.json` references its own placeholder. Switching models only changes which placeholder is used ‚Ä?env vars stay the same.

```
Before (single env var):
  LOBSTER_PROVIDER_API_KEY = <active provider's key>   ‚Ü?changes on switch

After (per-provider env vars):
  LOBSTER_APIKEY_SERVER    = <accessToken>              ‚Ü?always set
  LOBSTER_APIKEY_MOONSHOT  = <moonshot key>             ‚Ü?always set
  LOBSTER_APIKEY_ANTHROPIC = <anthropic key>            ‚Ü?always set
  LOBSTER_PROVIDER_API_KEY = <active key>               ‚Ü?legacy fallback
```

### Architecture

```
resolveAllProviderApiKeys() ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚îÄ‚î?
  (claudeSettings.ts)                                  ‚î?
  Enumerates all enabled providers + NextClaw-server   ‚î?
  Returns: { SERVER: token, MOONSHOT: key, ... }        ‚î?
                                                        ‚ñ?
collectSecretEnvVars() ‚óÑ‚îÄ‚îÄ‚îÄ‚îÄ Sets LOBSTER_APIKEY_<NAME> for each provider
  (openclawConfigSync.ts)    All injected at gateway spawn time

buildProviderSelection() ‚îÄ‚îÄ‚ñ?apiKey: '${LOBSTER_APIKEY_<NAME>}'
  (openclawConfigSync.ts)    Each provider references its own placeholder
```

### Env Var Naming Convention

| Provider | Env Var Name | Source |
|----------|-------------|--------|
| NextClaw-server | `LOBSTER_APIKEY_SERVER` | accessToken from auth |
| moonshot | `LOBSTER_APIKEY_MOONSHOT` | provider config apiKey |
| anthropic | `LOBSTER_APIKEY_ANTHROPIC` | provider config apiKey |
| ollama | `LOBSTER_APIKEY_OLLAMA` | `sk-NextClaw-local` (no key needed) |
| custom | `LOBSTER_APIKEY_CUSTOM` | provider config apiKey |
| (legacy) | `LOBSTER_PROVIDER_API_KEY` | active provider's key (backward compat) |

Formula: `LOBSTER_APIKEY_` + `providerName.toUpperCase().replace(/[^A-Z0-9]/g, '_')`

For NextClaw-server, hardcoded as `SERVER` (since it's a dynamic provider, not in app_config.providers).

### Changes

#### `src/main/libs/claudeSettings.ts`

New export `resolveAllProviderApiKeys()`:
- Reads auth tokens ‚Ü?sets `SERVER` key with accessToken
- Iterates `app_config.providers` ‚Ü?sets `<PROVIDER_NAME>` key for each enabled provider
- Skips providers without apiKey (except those that don't require one, like ollama)

#### `src/main/libs/openclawConfigSync.ts`

1. New helper `providerApiKeyEnvVar(providerName)` ‚Ü?`LOBSTER_APIKEY_<NAME>`
2. `buildProviderSelection()` ‚Ä?all 4 cases updated:
   - NextClaw-server: `${LOBSTER_APIKEY_SERVER}` (was inline apiKey)
   - moonshot+codingPlan: `${LOBSTER_APIKEY_MOONSHOT}` (was `${LOBSTER_PROVIDER_API_KEY}`)
   - moonshot: `${LOBSTER_APIKEY_MOONSHOT}` (was `${LOBSTER_PROVIDER_API_KEY}`)
   - default: `${LOBSTER_APIKEY_<PROVIDER>}` (was `${LOBSTER_PROVIDER_API_KEY}`)
3. `collectSecretEnvVars()` ‚Ä?calls `resolveAllProviderApiKeys()` to set all env vars, keeps legacy `LOBSTER_PROVIDER_API_KEY` for backward compat

### When Gateway Still Restarts (Expected)

| Scenario | Restarts? | Why |
|----------|-----------|-----|
| Switch Â•óÈ§ê‚ÜíËá™ÂÆö‰πâ | No | Both env vars pre-set |
| Switch between custom providers | No | Both env vars pre-set |
| User edits a provider's apiKey | Yes | Env var value changed |
| New provider enabled for first time | Yes | New env var added |
| accessToken refreshed | Yes | SERVER env var changed (infrequent) |

### Backward Compatibility

- `LOBSTER_PROVIDER_API_KEY` is still set (to active provider's key) as a legacy fallback
- Stale `openclaw.json` files referencing the old placeholder will still work
- After first sync, new placeholder format is written

## Testing

- Unit tests verify env var naming convention and switching stability
- Manual: switch between Â•óÈ§ê/Ëá™ÂÆö‰π?models, verify no `stopGateway`/`startGateway` in logs
- Manual: send messages after switch to verify correct model/apiKey is used
