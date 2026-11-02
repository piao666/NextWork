/**
 * Web Search Skill Configuration
 */

export interface BrowserConfig {
  /** Chrome executable path (auto-detected if not provided) */
  chromePath?: string;
  /** CDP debugging port */
  cdpPort: number;
  /** User data directory for browser isolation */
  userDataDir?: string;
  /** Whether to run browser headless */
  headless: boolean;
  /** Additional Chrome flags */
  chromeFlags?: string[];
}

export interface ServerConfig {
  /** Bridge server port */
  port: number;
  /** Bridge server host */
  host: string;
}

export interface SearchConfig {
  /** Default search engine */
  defaultEngine: 'auto' | 'bing' | 'google';
  /** Engine fallback order when defaultEngine is auto */
  fallbackOrder: Array<'google' | 'bing'>;
  /** Default max results per search */
  defaultMaxResults: number;
  /** Search timeout in milliseconds */
  searchTimeout: number;
  /** Navigation timeout in milliseconds */
  navigationTimeout: number;
}

export interface Config {
  browser: BrowserConfig;
  server: ServerConfig;
  search: SearchConfig;
}

/**
 * Default configuration
 */
const configuredServerPort = Number(process.env.WEB_SEARCH_PORT);

export const defaultConfig: Config = {
  browser: {
    cdpPort: 9222,
    // Search and fetch do not require a visible window. Headless mode avoids
    // desktop/GPU session failures while remaining configurable by callers.
    headless: true,
    chromeFlags: [
      ...(process.env.WEB_SEARCH_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
      '--no-first-run',
      '--no-default-browser-check',
      // Some Windows environments cannot initialize Chrome's GPU process.
      // Keep the managed browser usable for CDP even when hardware graphics
      // acceleration is unavailable.
      '--disable-gpu',
      '--disable-gpu-compositing',
      '--in-process-gpu',
      '--disable-gpu-sandbox',
      '--use-angle=swiftshader',
      '--remote-allow-origins=*',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding'
    ]
  },
  server: {
    port: Number.isInteger(configuredServerPort) && configuredServerPort > 0 && configuredServerPort <= 65535
      ? configuredServerPort
      : 8923,
    host: '127.0.0.1' // Localhost only for security
  },
  search: {
    defaultEngine: 'auto',
    fallbackOrder: ['google', 'bing'],
    defaultMaxResults: 10,
    searchTimeout: 30000, // 30 seconds
    navigationTimeout: 15000 // 15 seconds
  }
};

/**
 * Merge user config with defaults
 */
export function mergeConfig(userConfig?: Partial<Config>): Config {
  if (!userConfig) {
    return defaultConfig;
  }

  return {
    browser: { ...defaultConfig.browser, ...userConfig.browser },
    server: { ...defaultConfig.server, ...userConfig.server },
    search: { ...defaultConfig.search, ...userConfig.search }
  };
}
