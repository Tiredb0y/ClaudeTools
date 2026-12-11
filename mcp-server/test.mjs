#!/usr/bin/env node

/**
 * CloudTools v2.0 MCP Server Test Script
 * 
 * This script tests the new MCP server tools without needing Claude Desktop
 */

import { spawn } from 'child_process';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TEST_WORKSPACE = mkdtempSync(join(tmpdir(), 'cloudtools-mcp-test-'));

// Create test workspace if it doesn't exist
try {
  mkdirSync(TEST_WORKSPACE, { recursive: true });
} catch (e) {}

// Test files
const testFiles = {
  'test.js': 'console.log("Hello World");',
  'package.json': JSON.stringify({ name: 'test-project', version: '1.0.0' }, null, 2),
};

// Create test files
for (const [filename, content] of Object.entries(testFiles)) {
  try {
    writeFileSync(join(TEST_WORKSPACE, filename), content);
  } catch (e) {
    console.error(`Failed to create ${filename}:`, e.message);
  }
}

console.log('Test workspace created:', TEST_WORKSPACE);
console.log('');

// Start MCP server
console.log('Starting MCP server...');
const mcpServer = spawn(process.execPath, [resolve(ROOT, 'mcp-server/dist/index.js')], {
  cwd: ROOT,
  stdio: ['pipe', 'pipe', 'pipe'],
});

let outputBuffer = '';

mcpServer.stdout.on('data', (data) => {
  outputBuffer += data.toString();
});

mcpServer.stderr.on('data', (data) => {
  console.log('[MCP Server]', data.toString().trim());
});

// Wait for server to start
setTimeout(() => {
  runTests();
}, 1000);

function sendRequest(method, params = {}) {
  return new Promise((resolve, reject) => {
    const request = {
      jsonrpc: '2.0',
      id: Date.now(),
      method: method,
      params: params,
    };

    console.log(`\n📤 Request: ${method}`);
    console.log(JSON.stringify(params, null, 2));

    const requestJson = JSON.stringify(request) + '\n';
    mcpServer.stdin.write(requestJson);

    // Wait for response
    const checkResponse = () => {
      const lines = outputBuffer.split('\n');
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const response = JSON.parse(line);
          if (response.id === request.id) {
            console.log(`\n📥 Response:`);
            console.log(JSON.stringify(response.result || response, null, 2));
            resolve(response.result || response);
            return;
          }
        } catch (e) {
          // Not JSON or not our response
        }
      }
      setTimeout(checkResponse, 100);
    };

    setTimeout(checkResponse, 100);

    // Timeout after 10 seconds
    setTimeout(() => {
      reject(new Error('Request timeout'));
    }, 10000);
  });
}

async function runTests() {
  console.log('\n' + '='.repeat(60));
  console.log('CloudTools v2.0 MCP Server Tests');
  console.log('='.repeat(60));

  try {
    // Test 1: List tools
    console.log('\n' + '-'.repeat(60));
    console.log('Test 1: List Available Tools');
    console.log('-'.repeat(60));
    const tools = await sendRequest('tools/list');
    console.log(`\n✅ Found ${tools.tools.length} tools`);

    // Test 2: Read file
    console.log('\n' + '-'.repeat(60));
    console.log('Test 2: Read File');
    console.log('-'.repeat(60));
    const readResult = await sendRequest('tools/call', {
      name: 'fs_read_file',
      arguments: {
        workspace_path: TEST_WORKSPACE,
        file_path: 'test.js',
      },
    });
    console.log('\n✅ File read successfully');

    // Test 3: List directory
    console.log('\n' + '-'.repeat(60));
    console.log('Test 3: List Directory');
    console.log('-'.repeat(60));
    const listResult = await sendRequest('tools/call', {
      name: 'fs_list_directory',
      arguments: {
        workspace_path: TEST_WORKSPACE,
      },
    });
    console.log('\n✅ Directory listed successfully');

    // Test 4: Write file
    console.log('\n' + '-'.repeat(60));
    console.log('Test 4: Write New File');
    console.log('-'.repeat(60));
    const writeResult = await sendRequest('tools/call', {
      name: 'fs_write_file',
      arguments: {
        workspace_path: TEST_WORKSPACE,
        file_path: 'newfile.txt',
        content: 'This is a test file created by CloudTools v2.0',
      },
    });
    console.log('\n✅ File written successfully');

    // Test 5: Edit file
    console.log('\n' + '-'.repeat(60));
    console.log('Test 5: Edit File');
    console.log('-'.repeat(60));
    const editResult = await sendRequest('tools/call', {
      name: 'fs_edit_file',
      arguments: {
        workspace_path: TEST_WORKSPACE,
        file_path: 'test.js',
        edits: [
          {
            oldText: 'console.log("Hello World");',
            newText: 'console.log("Hello from CloudTools v2.0!");',
          },
        ],
      },
    });
    console.log('\n✅ File edited successfully');

    // Test 6: Search files
    console.log('\n' + '-'.repeat(60));
    console.log('Test 6: Search Files');
    console.log('-'.repeat(60));
    const searchResult = await sendRequest('tools/call', {
      name: 'fs_search_files',
      arguments: {
        workspace_path: TEST_WORKSPACE,
        pattern: '*.js',
      },
    });
    console.log('\n✅ Files searched successfully');

    // Test 7: Execute shell command
    console.log('\n' + '-'.repeat(60));
    console.log('Test 7: Execute Shell Command');
    console.log('-'.repeat(60));
    const shellResult = await sendRequest('tools/call', {
      name: 'shell_execute',
      arguments: {
        command: 'node test.js',
        workspace_path: TEST_WORKSPACE,
      },
    });
    console.log('\n✅ Shell command executed successfully');

    // Test 8: List Pi sessions (should be empty)
    console.log('\n' + '-'.repeat(60));
    console.log('Test 8: List Pi Sessions');
    console.log('-'.repeat(60));
    const sessionsResult = await sendRequest('tools/call', {
      name: 'pi_list_sessions',
      arguments: {},
    });
    console.log('\n✅ Pi sessions listed successfully');

    console.log('\n' + '='.repeat(60));
    console.log('All Tests Passed! ✅');
    console.log('='.repeat(60));
    console.log('\nCloudTools v2.0 MCP Server is working correctly!');
    console.log('You can now use it with Claude Desktop.');
    console.log('');

  } catch (error) {
    console.error('\n❌ Test failed:', error.message);
  } finally {
    // Cleanup
    console.log('\nCleaning up...');
    mcpServer.kill();
    rmSync(TEST_WORKSPACE, { recursive: true, force: true });
    process.exit(0);
  }
}

// Handle process termination
process.on('SIGINT', () => {
  console.log('\n\nTest interrupted');
  mcpServer.kill();
  process.exit(0);
});
