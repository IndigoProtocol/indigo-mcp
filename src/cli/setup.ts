#!/usr/bin/env node

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as readline from 'readline';

const CONFIG_PATHS: Record<string, Record<string, string>> = {
  'Claude Desktop': {
    darwin: path.join(
      os.homedir(),
      'Library',
      'Application Support',
      'Claude',
      'claude_desktop_config.json'
    ),
    win32: path.join(process.env.APPDATA || '', 'Claude', 'claude_desktop_config.json'),
    linux: path.join(os.homedir(), '.config', 'Claude', 'claude_desktop_config.json'),
  },
  'Claude Code': {
    darwin: path.join(os.homedir(), '.claude', 'settings.json'),
    win32: path.join(os.homedir(), '.claude', 'settings.json'),
    linux: path.join(os.homedir(), '.claude', 'settings.json'),
  },
  Cursor: {
    darwin: path.join(os.homedir(), '.cursor', 'mcp.json'),
    win32: path.join(os.homedir(), '.cursor', 'mcp.json'),
    linux: path.join(os.homedir(), '.cursor', 'mcp.json'),
  },
  Windsurf: {
    darwin: path.join(os.homedir(), '.codeium', 'windsurf', 'mcp_config.json'),
    win32: path.join(os.homedir(), '.codeium', 'windsurf', 'mcp_config.json'),
    linux: path.join(os.homedir(), '.codeium', 'windsurf', 'mcp_config.json'),
  },
};

interface ServerConfig {
  command: string;
  args: string[];
  env: Record<string, string>;
}

function detectNvmPath(): { isNvm: boolean; nodePath: string | null; npxPath: string | null } {
  const nodePath = process.execPath;
  const isNvm = nodePath.includes('.nvm/versions/node');

  if (isNvm) {
    const nodeDir = path.dirname(nodePath);
    const npxPath = path.join(nodeDir, 'npx');
    return { isNvm: true, nodePath: nodeDir, npxPath };
  }

  return { isNvm: false, nodePath: null, npxPath: null };
}

/**
 * Placeholders this wizard has written in place of a real key. Treated as
 * "no key set" when a later run finds one still sitting there.
 */
const KEY_PLACEHOLDERS = new Set(['your-blockfrost-project-id', 'your-chain-api-key']);

function getIndigoServerConfig(chainEnv: Record<string, string>): ServerConfig {
  const { isNvm, nodePath, npxPath } = detectNvmPath();

  if (isNvm && npxPath && nodePath) {
    // nvm detected - use full paths
    return {
      command: npxPath,
      args: ['-y', '@indigoprotocol/indigo-mcp'],
      env: {
        PATH: `${nodePath}:/usr/local/bin:/usr/bin:/bin`,
        INDEXER_URL: 'https://analytics.indigoprotocol.io/api',
        ...chainEnv,
      },
    };
  }

  // Standard config
  return {
    command: 'npx',
    args: ['-y', '@indigoprotocol/indigo-mcp'],
    env: {
      INDEXER_URL: 'https://analytics.indigoprotocol.io/api',
      ...chainEnv,
    },
  };
}

function createReadlineInterface(): readline.Interface {
  return readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
}

function question(rl: readline.Interface, prompt: string): Promise<string> {
  return new Promise((resolve) => {
    rl.question(prompt, (answer) => {
      resolve(answer.trim());
    });
  });
}

function selectOption(rl: readline.Interface, prompt: string, options: string[]): Promise<string> {
  return new Promise((resolve) => {
    console.log(`\n${prompt}`);
    options.forEach((opt, i) => console.log(`  ${i + 1}. ${opt}`));
    rl.question('\nEnter number: ', (answer) => {
      const index = parseInt(answer.trim()) - 1;
      if (index >= 0 && index < options.length) {
        resolve(options[index]);
      } else {
        console.log('Invalid selection, using first option.');
        resolve(options[0]);
      }
    });
  });
}

function readConfig(configPath: string): Record<string, unknown> {
  try {
    if (fs.existsSync(configPath)) {
      const content = fs.readFileSync(configPath, 'utf-8');
      return JSON.parse(content);
    }
  } catch {
    // File doesn't exist or is invalid JSON
  }
  return {};
}

function writeConfig(configPath: string, config: Record<string, unknown>): void {
  const dir = path.dirname(configPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
}

const BANNER = `
╔═══════════════════════════════════════════════════════════════╗
║                                                               ║
║   ██╗███╗   ██╗██████╗ ██╗ ██████╗  ██████╗                   ║
║   ██║████╗  ██║██╔══██╗██║██╔════╝ ██╔═══██╗                  ║
║   ██║██╔██╗ ██║██║  ██║██║██║  ███╗██║   ██║                  ║
║   ██║██║╚██╗██║██║  ██║██║██║   ██║██║   ██║                  ║
║   ██║██║ ╚████║██████╔╝██║╚██████╔╝╚██████╔╝                  ║
║   ╚═╝╚═╝  ╚═══╝╚═════╝ ╚═╝ ╚═════╝  ╚═════╝                   ║
║                                                               ║
║   ███╗   ███╗ ██████╗██████╗                                  ║
║   ████╗ ████║██╔════╝██╔══██╗                                 ║
║   ██╔████╔██║██║     ██████╔╝                                 ║
║   ██║╚██╔╝██║██║     ██╔═══╝                                  ║
║   ██║ ╚═╝ ██║╚██████╗██║                                      ║
║   ╚═╝     ╚═╝ ╚═════╝╚═╝                                      ║
║                                                               ║
║   60 tools for Cardano DeFi                                   ║
║                                                               ║
╚═══════════════════════════════════════════════════════════════╝
`;

async function main(): Promise<void> {
  console.log(BANNER);

  const rl = createReadlineInterface();
  const platform = process.platform as 'darwin' | 'win32' | 'linux';

  try {
    // Select client
    const clients = Object.keys(CONFIG_PATHS);
    const selectedClient = await selectOption(rl, 'Select your MCP client:', clients);

    // Get config path
    const configPath = CONFIG_PATHS[selectedClient][platform];
    if (!configPath) {
      console.error(`❌ Unsupported platform: ${platform}`);
      process.exit(1);
    }

    console.log(`\n📁 Config file: ${configPath}`);

    // Ask for the chain API key.
    //
    // Any provider serving the Blockfrost API will do. Blockfrost's own hosted
    // service shuts down on 31 January 2027, so the endpoint is asked for too
    // rather than assumed.
    console.log('\n💡 Transactions and on-chain reads need a Cardano chain API key from any');
    console.log('   Blockfrost-compatible provider:');
    console.log('     • Demeter — free tier, https://demeter.run/');
    console.log('     • Blockfrost — https://blockfrost.io/ (shuts down 31 January 2027)');
    const chainKey = await question(rl, 'Enter your chain API key (or press Enter to skip): ');
    const chainEndpoint = await question(
      rl,
      'Enter the API base URL (or press Enter for Blockfrost): '
    );

    // Read existing config
    const config = readConfig(configPath);

    // Ensure mcpServers exists
    if (!config.mcpServers) {
      config.mcpServers = {};
    }

    // Check for existing indigo config
    const existingServers = config.mcpServers as Record<string, Partial<ServerConfig>>;
    const existingIndigo = existingServers['indigo'];
    const existingEnv = existingIndigo?.env ?? {};

    // Both names are still read by the server, and an older config will only
    // have the Blockfrost one.
    const existingKeyVar = existingEnv.CHAIN_API_KEY ? 'CHAIN_API_KEY' : 'BLOCKFROST_API_KEY';
    const existingKey = existingEnv.CHAIN_API_KEY || existingEnv.BLOCKFROST_API_KEY;
    const existingEndpoint = existingEnv.CHAIN_API_ENDPOINT;

    // Detect nvm and get appropriate config
    const { isNvm, nodePath } = detectNvmPath();
    if (isNvm) {
      console.log(`\n🔧 Detected nvm (Node path: ${nodePath})`);
      console.log('   Using full paths in config for compatibility.');
    }

    const chainEnv: Record<string, string> = {};
    let keyVar = 'CHAIN_API_KEY';

    if (chainKey) {
      chainEnv.CHAIN_API_KEY = chainKey;
    } else if (existingKey && !KEY_PLACEHOLDERS.has(existingKey)) {
      // Preserve a key already in the config, under the name it was found:
      // rewriting BLOCKFROST_API_KEY to the new name would silently break a
      // downgrade to a server version that only reads the old one.
      chainEnv[existingKeyVar] = existingKey;
      keyVar = existingKeyVar;
    } else {
      chainEnv.CHAIN_API_KEY = 'your-chain-api-key';
    }

    // Only written when there is one: unset means the per-network Blockfrost
    // defaults, which is what a Blockfrost user wants.
    const endpoint = chainEndpoint || existingEndpoint;
    if (endpoint) {
      chainEnv.CHAIN_API_ENDPOINT = endpoint.replace(/\/+$/, '');
    }

    // Add indigo server
    const serverConfig = getIndigoServerConfig(chainEnv);

    existingServers['indigo'] = serverConfig;

    // Write config
    writeConfig(configPath, config);

    console.log(`\n✅ Added indigo server to ${selectedClient} config`);
    console.log(`   ${configPath}`);

    if (chainEnv.CHAIN_API_ENDPOINT) {
      console.log(`   Chain API endpoint: ${chainEnv.CHAIN_API_ENDPOINT}`);
    }

    if (!chainKey && chainEnv.CHAIN_API_KEY === 'your-chain-api-key') {
      console.log(`\n⚠️  Remember to add your chain API key as ${keyVar} in the config file.`);
      console.log('   Transactions and on-chain reads need it; the other tools work without it.');
    }

    if (chainEnv.CHAIN_API_ENDPOINT && !process.env.CARDANO_NETWORK) {
      console.log(
        '\n💡 CARDANO_NETWORK still selects the network (default: mainnet) — set it in the'
      );
      console.log('   same env block if your endpoint is not mainnet.');
    }

    console.log(`\n🔄 Restart ${selectedClient} to activate the changes.\n`);
  } finally {
    rl.close();
  }
}

main().catch((error) => {
  console.error('Setup failed:', error);
  process.exit(1);
});
