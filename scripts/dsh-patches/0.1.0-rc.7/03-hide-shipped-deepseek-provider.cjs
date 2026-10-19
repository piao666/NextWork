'use strict';

// Disable dsh's own shipped `deepseek-official` provider so the workbench
// model picker lists only the LobsterAI-managed routes (llm-pi-ai.providers).
//
// dsh always registers this provider regardless of credentials, and its
// settings schema has no `enabled` toggle, so the picker shows a "DeepSeek"
// group of two models on every install. The product contract for the harness
// is that the model chooser is driven by the company model list, so this
// patch neuters the plugin's registration (both the configurable-provider
// entry and the adapter registration, keeping `registration.replace` as a
// safe no-op for the settings change handler).
//
// Written as a transform rather than a diff, like the sibling patches: the
// published bundle's filename carries a content hash and `git apply` cannot
// touch paths under the gitignored vendor dir anyway.

const fs = require('fs');
const path = require('path');

const TARGET_DIR = ['node_modules', '@deepseek-ai', 'dsh-llm-deepseek', 'lib'];

const FROM =
  '\tctx.llm.registerConfigurableProviders([{\n' +
  '\t\tprovider: PROVIDER,\n' +
  '\t\tdisplayName: "DeepSeek",\n' +
  '\t\tsettingsNs: NS,\n' +
  '\t\tsettingsPath: []\n' +
  '\t}]);\n' +
  '\tconst registration = ctx.llm.registerAdapter([PROVIDER], adapter);';

const TO =
  '\t// LobsterAI build: the shipped deepseek-official provider is disabled so\n' +
  '\t// the model picker lists only LobsterAI-managed models (see 03-\n' +
  '\t// hide-shipped-deepseek-provider.cjs). The stub keeps the settings\n' +
  '\t// change handler\'s registration.replace call harmless.\n' +
  '\tconst registration = { replace() {} };';

const EXPECTED_SITES = 1;

module.exports = {
  description:
    'Hide dsh shipped deepseek provider registration so the picker only shows LobsterAI-managed models',
  apply(runtimeRoot) {
    const libDir = path.join(runtimeRoot, ...TARGET_DIR);
    if (!fs.existsSync(libDir)) {
      throw new Error(`dsh-llm-deepseek is not installed at ${libDir}`);
    }
    for (const name of fs.readdirSync(libDir).filter((entry) => entry.endsWith('.js'))) {
      const filePath = path.join(libDir, name);
      const contents = fs.readFileSync(filePath, 'utf8');
      const sites = contents.split(FROM).length - 1;
      if (sites === 0) continue;
      if (sites !== EXPECTED_SITES) {
        throw new Error(`${name}: expected ${EXPECTED_SITES} deepseek registration sites, found ${sites}`);
      }
      fs.writeFileSync(filePath, contents.split(FROM).join(TO));
      return `${name} (${EXPECTED_SITES} registration site patched)`;
    }
    throw new Error('no file in dsh-llm-deepseek/lib contains the provider registration block');
  },
};