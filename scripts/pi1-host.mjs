// Offline Pi 1.x load/lifecycle + native nested-tool/loadout regression.
// PI1_EXPECTED_VERSION selects an explicit compatibility target, never a floating latest.
// PI1_HOST_PACKAGE may point at the installed host rather than local dev deps.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { findPackageJSON } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
const expectedPiVersion = process.env.PI1_EXPECTED_VERSION ?? manifest.devDependencies['@earendil-works/pi-coding-agent'];
const expectedTypeboxVersion = manifest.devDependencies.typebox;
assert.match(expectedPiVersion, /^\d+\.\d+\.\d+$/, 'expected Pi version must be exact');
assert.match(expectedTypeboxVersion, /^\d+\.\d+\.\d+$/, 'expected TypeBox version must be exact');
for (const name of ['pi-coding-agent', 'pi-agent-core', 'pi-ai']) {
  const pkg = '@earendil-works/' + name;
  assert.equal(manifest.devDependencies[pkg], expectedPiVersion, pkg + ' manifest pin');
  const pkgPath = findPackageJSON(pkg, import.meta.url);
  assert(pkgPath, pkg + ' resolved manifest');
  assert.equal(JSON.parse(readFileSync(pkgPath, 'utf8')).version, expectedPiVersion, pkg + ' installed version');
}
const scratch = resolve(process.env.PI1_SCRATCH ?? join(repo, '.tmp'));
mkdirSync(scratch, { recursive: true });
const root = mkdtempSync(join(scratch, 'pi1-'));
const agentDir = join(root, 'agent');
mkdirSync(agentDir);
mkdirSync(join(root, '.pi'));
process.env.PI_CODING_AGENT_DIR = agentDir;
const vccConfigPath = join(agentDir, 'pi-vcc-config.json');
process.env.PI_VCC_CONFIG_PATH = vccConfigPath;
// Make the test independent of inherited VCC/Fabric settings.
delete process.env.PI_FABRIC_COMPACTION_ENGINE;
writeFileSync(vccConfigPath, JSON.stringify({ overrideDefaultCompaction: true, debug: false, semanticCompaction: { enabled: false } }));
const host = process.env.PI1_HOST_PACKAGE;
const hostEntry = process.env.PI1_HOST_ENTRY === 'bundle' ? 'dist/bundle/index.js' : 'dist/index.js';
const sdk = await import(host ? pathToFileURL(join(host, hostEntry)).href : '@earendil-works/pi-coding-agent');
const localSdkUrl = import.meta.resolve('@earendil-works/pi-coding-agent');
const localSdk = await import(localSdkUrl);
assert.equal(localSdk.VERSION, expectedPiVersion, 'resolved development SDK VERSION');
assert.equal(sdk.VERSION, expectedPiVersion, 'executing host VERSION');
const typeboxPackage = findPackageJSON('typebox', pathToFileURL(join(sdk.getPackageDir(), 'package.json')));
assert.equal(JSON.parse(readFileSync(typeboxPackage, 'utf8')).version, expectedTypeboxVersion, 'host TypeBox VERSION');
const aiPackage = findPackageJSON('@earendil-works/pi-ai/compat', pathToFileURL(join(sdk.getPackageDir(), 'package.json')));
const aiManifest = JSON.parse(readFileSync(aiPackage, 'utf8'));
assert.equal(aiManifest.version, expectedPiVersion, 'host pi-ai VERSION');
const aiUrl = pathToFileURL(join(dirname(aiPackage), aiManifest.exports['./compat'].import)).href;
const ai = await import(aiUrl);
const { fauxProvider, fauxAssistantMessage, fauxToolCall, getCurrentTools } = ai;

// Independent re-implementation of the E03-A provenance rule for host-level
// verification: a memory is Last Known Good only when a persisted VCC
// compaction with a proven semantic success directly parents it. A present
// report is authoritative; malformed, unknown-version or contradictory
// reports fail closed and never fall back to the legacy field (E03-A3/R01).
const resolveProvenLkg = (branch, semanticType) => {
  const byId = new Map(branch.filter(e => e.id).map(e => [e.id, e]));
  const provenSuccess = (details) => {
    if (details.report !== undefined) {
      const report = details.report;
      if (typeof report !== 'object' || report === null || Array.isArray(report)) return false;
      if (report.schemaVersion !== 1) return false;
      if (report.compactor !== undefined && report.compactor !== 'pi-vcc') return false;
      if (report.stage !== undefined && report.stage !== 'prepared') return false;
      // E03-B/C.1 R08: an explicit deterministic mode never proves a semantic
      // success even when semantic.status says success; terse historical
      // records that omit the mode stay eligible.
      if (report.mode !== undefined && report.mode !== 'hybrid') return false;
      const semantic = report.semantic;
      if (typeof semantic !== 'object' || semantic === null) return false;
      if (semantic.status !== 'success') return false;
      if (semantic.memory !== undefined && semantic.memory !== 'fresh') return false;
      if (semantic.failureCode !== undefined && semantic.failureCode !== null) return false;
      return true;
    }
    return details.semanticCompaction?.status === 'success';
  };
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    if (entry?.type !== 'compaction' || entry.details?.compactor !== 'pi-vcc') continue;
    if (!provenSuccess(entry.details)) continue;
    const parent = entry.parentId ? byId.get(entry.parentId) : undefined;
    if (parent?.type === 'custom' && parent.customType === semanticType) return parent.data;
  }
  return null;
};

test(expectedPiVersion + ': load, declarations, native nested validation/results, refresh and shutdown', { timeout: 30000 }, async () => {
  assert.equal(JSON.parse(readFileSync(join(sdk.getPackageDir(), 'package.json'), 'utf8')).version, expectedPiVersion);
  if (manifest.name === 'pi-namespace') writeFileSync(join(root, '.pi/namespace.json'), JSON.stringify({ builtinNamespace: 'fs', separator: '__' }));
  const settingsManager = sdk.SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false }, defaultTools: ['+codemode'] });
  const faux = fauxProvider({ provider: 'pi1-offline', api: 'pi1-offline-api', models: [{ id: 'test', name: 'Offline test', reasoning: false }], tokenSize: { min: 100, max: 100 } });
  const modelRuntime = await sdk.ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  await modelRuntime.refresh({ allowNetwork: false });
  const identityPath = join(root, 'identity.ts');
  globalThis[Symbol.for('pi1.host.identity')] = { AgentSession: sdk.AgentSession, Type: ai.Type };
  writeFileSync(identityPath, `import { AgentSession } from '@earendil-works/pi-coding-agent';
import { Type } from '@earendil-works/pi-ai';
import { Type as TypeboxType } from 'typebox';
export default function () {
 const expected = globalThis[Symbol.for('pi1.host.identity')];
 if (AgentSession !== expected.AgentSession || Type !== TypeboxType) throw new Error('Duplicate host module identity');
}`);
  const events = [], calls = [], errors = [];
  let api;
  const readName = manifest.name === 'pi-namespace' ? 'fs__read' : 'read';
  const loader = new sdk.DefaultResourceLoader({ cwd: root, agentDir, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    additionalExtensionPaths: [...manifest.pi.extensions.map(p => resolve(repo, p)), identityPath],
    extensionFactories: [sdk.createCodemodeExtension({ mode: 'only', models: false }), pi => {
      api = pi;
      for (const event of ['tool_call', 'tool_result', 'tool_execution_start', 'tool_execution_end', 'session_start', 'session_shutdown', 'provider_stream_event', 'agent_settled', 'session_compact']) pi.on(event, e => { events.push(e); });
      pi.on('tool_call', e => {
        if (e.toolName === 'probe_echo' && e.input.value === -1) return { block: true, reason: 'offline-policy-block' };
      });
      pi.registerTool({ name: 'probe_echo', label: 'Echo', description: 'Probe', exposure: 'codemode',
        parameters: { type: 'object', properties: { value: { type: 'integer' } }, required: ['value'], additionalProperties: false },
        outputSchema: { type: 'integer' },
        execute: async (_id, args) => { calls.push(args); return { content: [{ type: 'text', text: String(args.value) }], structuredContent: args.value, details: undefined }; } });
      pi.registerTool({ name: 'fabric_exec', label: 'Fabric contract probe', description: 'Native orchestrator', exposure: 'model-only',
        parameters: { type: 'object', properties: {} },
        prepareLoadout: loadout => ({ hiddenDeclarations: loadout.callable.map(t => t.name) }),
        async execute(_id, _args, signal, _update, ctx) {
          assert(ctx.tools.some(t => t.name === 'probe_echo'));
          assert(!ctx.tools.some(t => t.name === 'fabric_exec'));
          const result = await ctx.executeTool('probe_echo', { value: 7 }, { signal });
          assert.equal(result.isError, false);
          assert.equal(result.result.structuredContent, 7);
          const invalid = await ctx.executeTool('probe_echo', { value: {} }, { signal });
          assert.equal(invalid.isError, true);
          const read = await ctx.executeTool(readName, { path: identityPath }, { signal });
          assert.equal(read.isError, false);
          const blocked = await ctx.executeTool('probe_echo', { value: -1 }, { signal });
          assert.equal(blocked.isError, true, 'nested calls must respect tool_call policy');
          assert.match(JSON.stringify(blocked.result.content), /offline-policy-block/);
          return { content: [{ type: 'text', text: 'nested-ok' }], details: { nested: result.toolCall.id } };
        } });
    }] });
  let session;
  try {
    await loader.reload();
    assert.deepEqual(loader.getExtensions().errors, []);
    ({ session } = await sdk.createAgentSession({ cwd: root, agentDir, modelRuntime, model: modelRuntime.getModel('pi1-offline', 'test'), resourceLoader: loader, settingsManager, sessionManager: sdk.SessionManager.inMemory(root) }));
    session.extensionRunner.onError(e => errors.push(e));
    const sessionEvents = [];
    session.subscribe(e => { sessionEvents.push(e); });
    await session.bindExtensions({});
    const registered = loader.getExtensions().extensions;
    const owned = registered.find(e => manifest.pi.extensions.some(p => e.resolvedPath === resolve(repo, p)));
    assert(owned, 'manifest entrypoint loaded');
    assert(owned.handlers.size + owned.tools.size + owned.commands.size > 0, 'public registrations present');
    const command = { 'pi-invisible-continue': 'continue', '@monotykamary/pi-retry': 'retry', 'pi-queue-steer-factory': 'pause', 'pi-lazy-extensions': 'ext', 'pi-namespace': 'namespace', 'pi-vision-handoff': 'vision-handoff', '@monotykamary/pi-vcc': 'pi-vcc' }[manifest.name];
    if (command) assert(session.extensionRunner.getRegisteredCommands().some(c => c.name === command), `registered /${command}`);
    assert(session.getActiveToolNames().includes(readName));
    // A dynamic refresh must retain renamed builtins and callable-only exposure.
    api.registerTool({ name: 'late_probe', label: 'Late', description: 'Late', exposure: 'hidden', parameters: { type: 'object', properties: {} }, execute: async () => ({ content: [], details: undefined }) });
    assert(session.getActiveToolNames().includes(readName));
    assert(session.getCallableToolNames().includes('probe_echo'));
    assert(!session.getActiveToolNames().includes('probe_echo'));
    assert(!session.getCallableToolNames().includes('late_probe'));
    faux.setResponses([ctx => {
      const names = getCurrentTools(ctx.messages).map(t => t.name);
      assert(names.includes('fabric_exec'));
      assert(!names.includes(readName), 'Fabric/native codemode must hide declarations, not callable tools');
      assert(!names.includes('probe_echo'));
      return fauxAssistantMessage([fauxToolCall('fabric_exec', {}, { id: 'outer' })], { stopReason: 'toolUse' });
    }, fauxAssistantMessage('done')]);
    await session.prompt('offline nested probe');
    assert.equal(session.getLastAssistantText(), 'done');
    assert.deepEqual(calls, [{ value: 7 }]);
    assert(events.some(e => e.type === 'tool_result' && e.parentToolCallId === 'outer' && e.toolCallId === 'outer/1'));
    assert(events.some(e => e.type === 'tool_call' && e.parentToolCallId === 'outer' && e.toolCallId === 'outer/1' && e.input.value === 7), 'nested tool_call preserves parent, id and input');
    assert(events.some(e => e.type === 'tool_call' && e.parentToolCallId === 'outer' && e.input.value === -1), 'blocked calls still forward tool_call');
    assert(events.some(e => e.type === 'tool_execution_end' && typeof e.durationMs === 'number'), '1.1 records final execution duration');
    assert(!session.messages.some(m => m.role === 'toolResult' && m.toolName === 'probe_echo'), 'nested calls do not enter transcript');
    assert(events.some(e => e.type === 'tool_result' && e.toolName === readName && e.parentToolCallId === 'outer'), 'builtin wrappers emit their registered namespace');
    const outer = session.messages.find(m => m.role === 'toolResult' && m.toolCallId === 'outer');
    assert(outer?.nestedCalls, 'native nested audit record is retained');
    assert.equal(outer.isError, false, JSON.stringify(outer));
    faux.setResponses([fauxAssistantMessage([fauxToolCall('codemode', { code: 'return await tools.probe_echo({ value: 11 });' }, { id: 'code-outer' })], { stopReason: 'toolUse' }), fauxAssistantMessage('code-done')]);
    await session.prompt('offline native codemode probe');
    const codeResult = session.messages.find(m => m.role === 'toolResult' && m.toolCallId === 'code-outer');
    assert.equal(codeResult?.isError, false, JSON.stringify(codeResult));
    assert.deepEqual(calls, [{ value: 7 }, { value: 11 }]);
    assert(events.some(e => e.type === 'tool_result' && e.parentToolCallId === 'code-outer'));
    if (manifest.name === 'pi-invisible-continue') {
      const users = session.messages.filter(m => m.role === 'user').length;
      faux.setResponses([ctx => { assert(!JSON.stringify(ctx.messages).includes('pi-invisible-continue:resume')); return fauxAssistantMessage('continued'); }]);
      await session.prompt('/continue');
      await session.waitForIdle();
      assert.equal(session.getLastAssistantText(), 'continued');
      assert.equal(session.messages.filter(m => m.role === 'user').length, users);
    }
    const beforeCompactionCalls = faux.state.callCount;
    settingsManager.applyOverrides({ compaction: { enabled: false, keepRecentTokens: 0, reserveTokens: 1024 } });
    const compacted = await session.compact('__pi_vcc__');
    assert(compacted.summary.length > 0);
    assert.equal(faux.state.callCount, beforeCompactionCalls, 'VCC compaction is algorithmic, never a model call');
    const checkpoint = session.sessionManager.getBranch().findLast(e => e.type === 'compaction');
    assert(checkpoint?.fromHook);
    assert(checkpoint.systemMessage, 'Pi owns the system/tool checkpoint');
    faux.setResponses([context => { assert(getCurrentTools(context.messages).some(t => t.name === 'codemode')); return fauxAssistantMessage('after-compact'); }]);
    await session.prompt('continue after compaction');
    assert.equal(session.getLastAssistantText(), 'after-compact');
    const usersBeforeResume = session.messages.filter(m => m.role === 'user').length;
    faux.setResponses([context => {
      assert(!JSON.stringify(context.messages).includes('pi-vcc:resume-after-compaction'));
      assert(getCurrentTools(context.messages).some(t => t.name === 'codemode'));
      return fauxAssistantMessage('invisibly resumed after checkpoint');
    }]);
    api.sendMessage({ customType: 'pi-vcc:resume-after-compaction', content: [], display: false, details: undefined }, { triggerTurn: true, deliverAs: 'followUp' });
    await session.waitForIdle();
    assert.equal(session.getLastAssistantText(), 'invisibly resumed after checkpoint');
    assert.equal(session.messages.filter(m => m.role === 'user').length, usersBeforeResume);
    // VCC must leave compilation to the selected Fabric owner, even when VCC
    // is dispatched first. This exercises real native hook composition, not
    // direct invocation of the VCC callback or a live summarization request.
    const previousEngine = process.env.PI_FABRIC_COMPACTION_ENGINE;
    process.env.PI_FABRIC_COMPACTION_ENGINE = 'fabric';
    let fabricClaims = 0;
    const removeFabricOwner = api.on('session_before_compact', event => {
      if (event.customInstructions === '__pi_vcc__') return;
      assert.equal(event._piVccOverriding, undefined, 'VCC did not claim Fabric compaction');
      event._fabricCompaction = true;
      fabricClaims++;
      return { compaction: {
        summary: 'Offline Fabric-owned checkpoint',
        firstKeptEntryId: event.preparation.firstKeptEntryId,
        tokensBefore: event.preparation.tokensBefore,
        details: { compactor: 'fabric-contract-probe' },
      } };
    });
    try {
      const callsBeforeFabric = faux.state.callCount;
      const delegated = await session.compact('offline Fabric ownership');
      assert.equal(delegated.summary, 'Offline Fabric-owned checkpoint');
      assert.equal(fabricClaims, 1);
      assert.equal(faux.state.callCount, callsBeforeFabric);
      assert.equal(session.sessionManager.getBranch().findLast(e => e.type === 'compaction')?.details?.compactor, 'fabric-contract-probe');
      // Pi refuses repeated compaction without new context, and VCC needs
      // more than two live messages. Add two ordinary offline turns before
      // testing the explicit override of the Fabric owner.
      faux.setResponses([
        fauxAssistantMessage('fresh work before explicit VCC compaction'),
        fauxAssistantMessage('more work with a summarizable earlier turn'),
      ]);
      await session.prompt('new work for explicit VCC ownership');
      await session.prompt('second turn before explicit VCC ownership');
      const explicit = await session.compact('__pi_vcc__');
      assert(explicit.summary.length > 0);
      assert.equal(fabricClaims, 1, 'explicit /pi-vcc remains VCC-owned');
      assert.equal(session.sessionManager.getBranch().findLast(e => e.type === 'compaction')?.details?.compactor, 'pi-vcc');
      assert.equal(faux.state.callCount, callsBeforeFabric + 2, 'only fresh user turns call the provider, never either compiler');
    } finally {
      removeFabricOwner();
      if (previousEngine === undefined) delete process.env.PI_FABRIC_COMPACTION_ENGINE;
      else process.env.PI_FABRIC_COMPACTION_ENGINE = previousEngine;
    }
    // Raw provider callbacks are awaited in order before normalized content.
    // Faux does not emit them itself: its response factory simulates a native
    // provider's parsed data through the actual SDK-supplied stream options.
    const rawData = [{ type: 'pi110-raw', ordinal: 1 }, { type: 'pi110-raw', ordinal: 2 }];
    faux.setResponses([async (_context, options, _state, model) => {
      assert.equal(typeof options.onProviderStreamEvent, 'function');
      for (const data of rawData) await options.onProviderStreamEvent(data, model);
      return fauxAssistantMessage('raw-stream-complete');
    }]);
    await session.prompt('offline raw-stream probe');
    const rawEvents = events.filter(e => e.type === 'provider_stream_event');
    assert.deepEqual(rawEvents.map(e => e.data), rawData);
    assert(rawEvents.every(e => e.provider === 'pi1-offline' && e.api === 'pi1-offline-api' && e.model === 'test'));
    assert.equal(session.getLastAssistantText(), 'raw-stream-complete');
    assert(!JSON.stringify(session.sessionManager.getEntries()).includes('pi110-raw'), 'raw events are notification-only');
    assert.equal(events.filter(e => e.type === 'agent_settled').at(-1)?.aborted, false);
    assert.equal(sessionEvents.filter(e => e.type === 'agent_settled').at(-1)?.aborted, false);

    // Cancel an active request, not a synthetic event. Abort must settle once,
    // never retry/compact, and the next run must clear the cancellation flag.
    let entered;
    const ready = new Promise(resolve => { entered = resolve; });
    faux.setResponses([async (_context, options) => {
      entered();
      await new Promise(resolve => {
        if (options.signal.aborted) resolve();
        else options.signal.addEventListener('abort', resolve, { once: true });
      });
      return fauxAssistantMessage('cancelled');
    }]);
    const beforeAbort = events.filter(e => e.type === 'agent_settled').length;
    const active = session.prompt('offline cancellation probe');
    await ready;
    const callsAtAbort = faux.state.callCount;
    await session.abort();
    await active;
    await session.waitForIdle();
    assert.equal(faux.state.callCount, callsAtAbort, 'cancellation never retries');
    assert.equal(events.filter(e => e.type === 'agent_settled').length, beforeAbort + 1);
    assert.equal(events.filter(e => e.type === 'agent_settled').at(-1)?.aborted, true);
    assert.equal(sessionEvents.filter(e => e.type === 'agent_settled').at(-1)?.aborted, true);
    faux.setResponses([fauxAssistantMessage('after-abort')]);
    await session.prompt('offline run after cancellation');
    assert.equal(session.getLastAssistantText(), 'after-abort');
    assert.equal(events.filter(e => e.type === 'agent_settled').at(-1)?.aborted, false);
    assert.equal(sessionEvents.filter(e => e.type === 'agent_settled').at(-1)?.aborted, false);


    // Exercise the real session_before_compact lifecycle, including durable
    // custom entries and a subsequent compaction. All inference is simulated.
    // The test uses an explicit localhost fallback for the faux provider,
    // never a managed LIM endpoint or an external server.
    const semanticMarker = '<!-- pi-vcc-semantic:v1 -->';
    const semanticType = 'pi-vcc-semantic-memory-v1';
    const semanticRequests = [];
    let semanticReply;
    // Queue of {status, reply} responses consumed per dispatched request;
    // empty queue falls back to the 200 semanticReply used by earlier scenarios.
    const semanticQueue = [];
    const semanticServer = createServer((req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          semanticRequests.push({ path: req.url, method: req.method, body: JSON.parse(body) });
          res.setHeader('content-type', 'application/json');
          const queued = semanticQueue.shift();
          res.statusCode = queued ? queued.status : 200;
          res.end(JSON.stringify(queued ? queued.reply : semanticReply));
        } catch {
          res.statusCode = 400;
          res.end('{}');
        }
      });
    });
    try {
      await new Promise((ok, reject) => {
        semanticServer.once('error', reject);
        semanticServer.listen(0, '127.0.0.1', ok);
      });
      const endpoint = 'http://127.0.0.1:' + semanticServer.address().port + '/v1/chat/completions';
      const semanticConfig = (enabled, maxAttempts, lifecycle = false) => writeFileSync(vccConfigPath, JSON.stringify({
        overrideDefaultCompaction: true, debug: false,
        fileIndex: lifecycle,
        semanticCompaction: { enabled, endpoint, lifecycle, incremental: lifecycle, timeoutMs: 2000, maxOutputTokens: 512,
          ...(maxAttempts ? { maxAttempts } : {}) },
      }));
      semanticConfig(true);
      faux.setResponses([
        fauxAssistantMessage('Decision A remains the active approach.'),
        fauxAssistantMessage('Prepared a follow-up check.'),
      ]);
      await session.prompt('Use synthetic decision A for this compatibility probe.');
      await session.prompt('Continue the compatibility probe.');
      const evidence = session.sessionManager.getBranch().findLast(e =>
        e.type === 'message' && e.message.role === 'user' &&
        JSON.stringify(e.message.content).includes('synthetic decision A'));
      assert(evidence, 'semantic evidence must be a real session entry');
      semanticReply = { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
        schemaVersion: 1, updatedAt: '2026-01-01T00:00:00.000Z',
        goals: [], findings: [],
        decisions: [{ id: 'decision-a', decision: 'Use synthetic decision A',
          status: 'active', evidenceEntryIds: [evidence.id] }],
        rejectedApproaches: [], openQuestions: [], blockers: [], preferences: [],
      }) } }] };
      const beforeSemanticCalls = faux.state.callCount;
      const hybrid = await session.compact('__pi_vcc__');
      assert.equal(faux.state.callCount, beforeSemanticCalls, 'hybrid uses only its explicit semantic endpoint');
      assert.equal(semanticRequests.length, 1, 'exactly one semantic request');
      assert.equal(semanticRequests[0].method, 'POST');
      assert.equal(semanticRequests[0].path, '/v1/chat/completions');
      assert.equal(semanticRequests[0].body.model, 'test');
      assert.equal(semanticRequests[0].body.max_tokens, 512);
      assert.equal(semanticRequests[0].body.response_format.json_schema.strict, true);
      assert(hybrid.summary.includes(semanticMarker), 'semantic memory is rendered');
      assert(hybrid.summary.includes('Use synthetic decision A'));
      const hybridBranch = session.sessionManager.getBranch();
      const hybridCheckpoint = hybridBranch.findLast(e => e.type === 'compaction');
      assert.equal(hybridCheckpoint?.details?.semanticCompaction?.status, 'success');
      assert.equal(hybridCheckpoint?.details?.report?.schemaVersion, 1);
      assert.equal(hybridCheckpoint?.details?.report?.stage, 'prepared');
      assert.equal(hybridCheckpoint?.details?.report?.semantic?.memory, 'fresh');
      assert.equal(hybridCheckpoint?.details?.report?.tokensAfter, null);
      const stored = hybridBranch.findLast(e => e.type === 'custom' && e.customType === semanticType);
      assert(stored, 'semantic state is persisted on the active session lineage');
      assert.equal(stored.data.decisions[0].id, 'decision-a');
      assert.deepEqual(stored.data.decisions[0].evidenceEntryIds, [evidence.id]);
      // E03-A3 on the real 1.8.0 lifecycle: the committed compaction must
      // carry the memory entry as its direct parent, the proven LKG link.
      assert.equal(hybridCheckpoint.parentId, stored.id,
        'compaction directly parents the persisted semantic memory (proven LKG link)');

      faux.setResponses([
        fauxAssistantMessage('Continuing after hybrid compaction.'),
        fauxAssistantMessage('Ready to compact again.'),
      ]);
      await session.prompt('Perform another synthetic check.');
      await session.prompt('Continue after that check.');
      semanticReply = { choices: [{ finish_reason: 'length', message: { content: '{"incomplete":' } }] };
      const beforeFailureCalls = faux.state.callCount;
      const failedHybrid = await session.compact('__pi_vcc__');
      assert.equal(faux.state.callCount, beforeFailureCalls, 'no native model retry on failed semantic pass');
      assert.equal(semanticRequests.length, 2, 'no extra semantic retry');
      const failedBranch = session.sessionManager.getBranch();
      const failedCheckpoint = failedBranch.findLast(e => e.type === 'compaction');
      assert.equal(failedCheckpoint?.details?.semanticCompaction?.status, 'failed');
      assert.equal(failedCheckpoint?.details?.semanticCompaction?.failureCode, 'truncated');
      assert.equal(failedCheckpoint?.details?.report?.semantic?.memory, 'stale');
      assert.equal(failedCheckpoint?.details?.report?.semantic?.httpRequests, null);
      assert(failedHybrid.summary.includes('Use synthetic decision A'), 'previous semantic state survives failure');
      assert(failedHybrid.summary.includes('may be outdated'), 'retained state is marked stale');
      assert.equal(failedBranch.filter(e => e.type === 'custom' && e.customType === semanticType).length, 1,
        'failed pass does not persist replacement memory');

      // E02-C02 negative control on the real host: HTTP 200 whose content
      // repairs to a formally valid but empty object. It must be rejected as
      // empty-candidate, keep the Last Known Good memory (still reachable via
      // the proven parent link from before the failed passes) and never emit
      // the legacy "empty" status.
      faux.setResponses([
        fauxAssistantMessage('Synthetic turn before the empty-candidate control.'),
        fauxAssistantMessage('Second synthetic turn before the control.'),
      ]);
      await session.prompt('Prepare the empty-candidate negative control.');
      await session.prompt('Continue towards the negative control.');
      semanticReply = { choices: [{ finish_reason: 'stop', message: { content: '{}' } }] };
      const beforeEmptyCalls = faux.state.callCount;
      const emptyResult = await session.compact('__pi_vcc__');
      assert.equal(faux.state.callCount, beforeEmptyCalls, 'no native model call for the rejected candidate');
      assert.equal(semanticRequests.length, 3, 'the empty candidate used exactly one semantic request');
      assert.notEqual(emptyResult.summary, undefined);
      const emptyBranch = session.sessionManager.getBranch();
      const emptyCheckpoint = emptyBranch.findLast(e => e.type === 'compaction');
      assert.equal(emptyCheckpoint?.details?.semanticCompaction?.status, 'failed',
        'empty candidate is a failure, never the legacy empty status');
      assert.equal(emptyCheckpoint?.details?.semanticCompaction?.failureCode, 'empty-candidate');
      assert.equal(emptyCheckpoint?.details?.report?.semantic?.memory, 'stale',
        'Last Known Good memory survives an empty candidate');
      assert(emptyResult.summary.includes('Use synthetic decision A'),
        'Last Known Good content is retained in the stale rendering');
      assert(emptyResult.summary.includes('may be outdated'),
        'retained Last Known Good memory is marked stale');
      assert.equal(emptyBranch.filter(e => e.type === 'custom' && e.customType === semanticType).length, 1,
        'rejected empty candidate is never persisted');
      const linkedLkg = resolveProvenLkg(emptyBranch, semanticType);
      assert.equal(linkedLkg?.decisions?.[0]?.id, 'decision-a',
        'the proven LKG link still resolves decision-a through the pre-failure compaction');

      // E03-A4 abort window on the real host (R02): cancellation after the
      // candidate memory append but before Pi's checkpoint persistence.
      // The VCC extension loads before inline factories and
      // extensionRunner.emit awaits every session_before_compact handler,
      // so this later handler runs only after the candidate was appended.
      // abortCompaction() is the SDK's own cancellation path: compact()'s
      // post-hook abort check then refuses appendCompaction, leaving a real
      // orphan candidate in the active lineage. No mocked callbacks.
      faux.setResponses([
        fauxAssistantMessage('Work before the abort-window control.'),
        fauxAssistantMessage('More work before the abort-window control.'),
      ]);
      await session.prompt('Prepare the abort-window control.');
      await session.prompt('Continue towards the abort-window control.');
      const abortEvidence = [...session.sessionManager.getBranch()].reverse().find(
        e => e.type === 'message' && e.message.role === 'user' &&
          JSON.stringify(e.message.content).includes('Prepare the abort-window control'));
      assert(abortEvidence, 'abort-window evidence entry must be a real session entry');
      semanticReply = { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
        schemaVersion: 1, updatedAt: '2026-01-01T00:00:00.000Z',
        goals: [], findings: [],
        decisions: [{ id: 'decision-orphan', decision: 'Candidate orphaned by the abort',
          status: 'active', evidenceEntryIds: [abortEvidence.id] }],
        rejectedApproaches: [], openQuestions: [], blockers: [], preferences: [],
      }) } }] };
      const compactionsBeforeAbort = session.sessionManager.getBranch().filter(e => e.type === 'compaction').length;
      const semanticRequestsBeforeAbort = semanticRequests.length;
      let observedAppendedCandidate = false;
      const removeAbortInjector = api.on('session_before_compact', event => {
        if (event.customInstructions !== '__pi_vcc__') return;
        // Hard window proof: the candidate must already be persisted before
        // this handler runs; a missed window fails the probe instead of
        // faking lifecycle evidence.
        observedAppendedCandidate = session.sessionManager.getBranch().some(
          e => e.type === 'custom' && e.customType === semanticType &&
            e.data?.decisions?.[0]?.id === 'decision-orphan');
        assert(observedAppendedCandidate,
          'abort injector must observe the appended candidate (E03-A4 window)');
        session.abortCompaction();
      });
      try {
        await assert.rejects(() => session.compact('__pi_vcc__'), /cancel|abort/i);
      } finally {
        removeAbortInjector();
      }
      assert(observedAppendedCandidate, 'the abort was injected after the memory append');
      const abortBranch = session.sessionManager.getBranch();
      assert.equal(abortBranch.filter(e => e.type === 'compaction').length, compactionsBeforeAbort,
        'the aborted pass persisted no checkpoint');
      assert.equal(semanticRequests.length, semanticRequestsBeforeAbort + 1,
        'the aborted pass used exactly one semantic request');
      const orphan = [...abortBranch].reverse().find(
        e => e.type === 'custom' && e.customType === semanticType &&
          e.data?.decisions?.[0]?.id === 'decision-orphan');
      assert(orphan, 'the candidate memory stays persisted as an orphan');
      assert.equal(abortBranch.filter(e => e.type === 'custom' && e.customType === semanticType).length, 2,
        'exactly one orphan candidate was appended');
      assert.equal(resolveProvenLkg(abortBranch, semanticType)?.decisions?.[0]?.id, 'decision-a',
        'the orphan candidate is never selected as Last Known Good');

      // The next successful compaction after the abort must commit cleanly
      // and become the new proven Last Known Good memory.
      faux.setResponses([
        fauxAssistantMessage('Work after the aborted compaction.'),
        fauxAssistantMessage('Ready for the recovery compaction.'),
      ]);
      await session.prompt('Recover after the aborted compaction.');
      await session.prompt('Continue towards the recovery compaction.');
      const semanticRequestsBeforeRecovery = semanticRequests.length;
      semanticReply = { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
        schemaVersion: 1, updatedAt: '2026-01-01T00:00:00.000Z',
        goals: [], findings: [],
        decisions: [{ id: 'decision-recovered', decision: 'Recovered decision after the abort',
          status: 'active', evidenceEntryIds: [abortEvidence.id] }],
        rejectedApproaches: [], openQuestions: [], blockers: [], preferences: [],
      }) } }] };
      const recovered = await session.compact('__pi_vcc__');
      // The recovery request that was ACTUALLY dispatched to the semantic
      // endpoint must adopt the original Last Known Good memory as its
      // previous memory and must not carry the uncommitted orphan candidate.
      // Checking the independent host resolver alone would not prove this.
      assert.equal(semanticRequests.length, semanticRequestsBeforeRecovery + 1,
        'the recovery pass dispatched exactly one semantic request');
      const recoveryRequest = semanticRequests[semanticRequests.length - 1];
      assert.equal(recoveryRequest.path, '/v1/chat/completions');
      const recoveryContent = recoveryRequest.body.messages
        .map(m => typeof m.content === 'string' ? m.content
          : JSON.stringify(m.content ?? '')).join('\n');
      const previousBlock = recoveryContent.match(/<previous_memory>\n([\s\S]*?)\n<\/previous_memory>/);
      assert(previousBlock, 'the recovery request carries a previous_memory block');
      assert(previousBlock[1].includes('Use synthetic decision A'),
        'the recovery previous_memory is the original LKG memory (decision-a)');
      assert(!previousBlock[1].includes('Candidate orphaned by the abort') &&
        !previousBlock[1].includes('decision-orphan'),
        'the aborted orphan candidate never enters the recovery previous_memory');
      const recoveryBranch = session.sessionManager.getBranch();
      const recoveryCheckpoint = recoveryBranch.findLast(e => e.type === 'compaction');
      assert.equal(recoveryCheckpoint?.details?.semanticCompaction?.status, 'success',
        'the compaction after the aborted pass succeeds');
      assert.equal(recoveryCheckpoint?.details?.report?.semantic?.memory, 'fresh');
      const recoveredMemory = recoveryBranch.findLast(e => e.type === 'custom' && e.customType === semanticType);
      assert.equal(recoveredMemory?.data?.decisions?.[0]?.id, 'decision-recovered');
      assert.equal(recoveryCheckpoint.parentId, recoveredMemory.id,
        'the recovery compaction commits with the recovered memory as direct parent');
      assert.equal(resolveProvenLkg(recoveryBranch, semanticType)?.decisions?.[0]?.id, 'decision-recovered',
        'the next successful compaction becomes the new Last Known Good');
      assert(recovered.summary.includes('Recovered decision after the abort'),
        'the recovery summary renders the new memory');

      // E03-B2/B3 on the real 1.8.0 lifecycle: an allowlisted 502 is retried
      // exactly once with the identical request; the second candidate becomes
      // the new committed memory and the attempt telemetry is persisted in the
      // real compaction checkpoint.
      faux.setResponses([
        fauxAssistantMessage('Work before the bounded-retry control.'),
        fauxAssistantMessage('More work before the bounded-retry control.'),
      ]);
      await session.prompt('Prepare the bounded-retry control.');
      await session.prompt('Continue towards the bounded-retry control.');
      const retryEvidence = [...session.sessionManager.getBranch()].reverse().find(
        e => e.type === 'message' && e.message.role === 'user' &&
          JSON.stringify(e.message.content).includes('Prepare the bounded-retry control'));
      assert(retryEvidence, 'bounded-retry evidence entry must be a real session entry');
      semanticConfig(true, 2);
      const semanticRequestsBeforeRetry = semanticRequests.length;
      semanticQueue.push(
        { status: 502, reply: { error: { code: 'structured_output_failed',
          message: 'SECRET provider detail' } } },
        { status: 200, reply: { usage: { prompt_tokens: 11, completion_tokens: 22, total_tokens: 33 },
          choices: [{ finish_reason: 'stop',
          message: { content: JSON.stringify({
            schemaVersion: 1, updatedAt: '2026-01-01T00:00:00.000Z',
            goals: [], findings: [],
            decisions: [{ id: 'decision-retry', decision: 'Retried decision after a structured-output failure',
              status: 'active', evidenceEntryIds: [retryEvidence.id] }],
            rejectedApproaches: [], openQuestions: [], blockers: [], preferences: [],
          }) } }] } },
      );
      const retried = await session.compact('__pi_vcc__');
      assert.equal(semanticRequests.length, semanticRequestsBeforeRetry + 2,
        'the bounded retry dispatched exactly two attempts');
      const retryRequest1 = semanticRequests[semanticRequests.length - 2];
      const retryRequest2 = semanticRequests[semanticRequests.length - 1];
      assert.deepEqual(retryRequest1.body, retryRequest2.body,
        'the retry re-dispatches the identical request from the same previous good memory');
      const retryContent = retryRequest2.body.messages
        .map(m => typeof m.content === 'string' ? m.content
          : JSON.stringify(m.content ?? '')).join('\n');
      assert(retryContent.includes('Recovered decision after the abort'),
        'the retry request carries the last committed memory as previous memory');
      assert(retried.summary.includes('Retried decision after a structured-output failure'),
        'the retried candidate is rendered into the summary');
      const retryBranch = session.sessionManager.getBranch();
      const retryCheckpoint = retryBranch.findLast(e => e.type === 'compaction');
      assert.equal(retryCheckpoint?.details?.semanticCompaction?.status, 'success');
      const retryAttempts = retryCheckpoint?.details?.report?.semanticAttempts;
      assert.equal(retryAttempts?.schemaVersion, 1);
      assert.equal(retryAttempts?.requestCount, 2);
      assert.equal(retryAttempts?.attempts?.length, 2);
      assert.equal(retryAttempts?.candidateDisposition, 'accepted-for-commit');
      // The first attempt had an error body without usage: incomplete coverage.
      assert.equal(retryAttempts?.usageComplete, false);
      assert.equal(retryAttempts?.attempts?.[0]?.ordinal, 1);
      assert.equal(retryAttempts?.attempts?.[0]?.outcome, 'request-failed');
      assert.equal(retryAttempts?.attempts?.[0]?.failureCode, 'http');
      assert.equal(retryAttempts?.attempts?.[0]?.httpStatus, 502);
      assert.equal(retryAttempts?.attempts?.[0]?.providerErrorCode, 'structured_output_failed');
      assert.equal(retryAttempts?.attempts?.[0]?.finishReason, null);
      assert.equal(retryAttempts?.attempts?.[0]?.schemaRepair, null);
      assert.equal(retryAttempts?.attempts?.[0]?.usage?.totalTokens, null);
      assert.equal(retryAttempts?.attempts?.[1]?.ordinal, 2);
      assert.equal(retryAttempts?.attempts?.[1]?.outcome, 'candidate-valid');
      assert.equal(retryAttempts?.attempts?.[1]?.httpStatus, 200);
      assert.equal(retryAttempts?.attempts?.[1]?.finishReason, 'stop');
      assert.deepEqual(retryAttempts?.attempts?.[1]?.usage,
        { promptTokens: 11, completionTokens: 22, totalTokens: 33 });
      assert.equal(retryCheckpoint?.details?.report?.semantic?.memory, 'fresh');
      assert.equal(retryCheckpoint?.details?.report?.semantic?.httpRequests, null,
        'the legacy httpRequests field stays unfaked');
      assert.equal(resolveProvenLkg(retryBranch, semanticType)?.decisions?.[0]?.id, 'decision-retry',
        'the retried candidate becomes the new Last Known Good');
      assert(!JSON.stringify(retryCheckpoint?.details).includes('SECRET'),
        'no raw provider text leaks into the persisted report');

      // E03-B terminal control on the real host: a 502 whose provider code is
      // NOT allowlisted is terminal even with maxAttempts 2 — one dispatch,
      // no retry loop, stale Last Known Good retained.
      faux.setResponses([
        fauxAssistantMessage('Work before the terminal-error control.'),
        fauxAssistantMessage('More work before the terminal-error control.'),
      ]);
      await session.prompt('Prepare the terminal-error control.');
      await session.prompt('Continue towards the terminal-error control.');
      const semanticRequestsBeforeTerminal = semanticRequests.length;
      semanticQueue.push({ status: 502, reply: { error: { code: 'gateway_blowoff',
        message: 'SECRET terminal detail' } } });
      const terminalResult = await session.compact('__pi_vcc__');
      assert.equal(semanticRequests.length, semanticRequestsBeforeTerminal + 1,
        'a non-allowlisted 502 is terminal: no second attempt');
      const terminalBranch = session.sessionManager.getBranch();
      const terminalCheckpoint = terminalBranch.findLast(e => e.type === 'compaction');
      assert.equal(terminalCheckpoint?.details?.semanticCompaction?.status, 'failed');
      assert.equal(terminalCheckpoint?.details?.semanticCompaction?.failureCode, 'http');
      assert.equal(terminalCheckpoint?.details?.report?.semantic?.memory, 'stale');
      const terminalAttempts = terminalCheckpoint?.details?.report?.semanticAttempts;
      assert.equal(terminalAttempts?.requestCount, 1);
      assert.equal(terminalAttempts?.candidateDisposition, 'rejected');
      assert.equal(terminalAttempts?.attempts?.[0]?.outcome, 'request-failed');
      assert.equal(terminalAttempts?.attempts?.[0]?.failureCode, 'http');
      assert.equal(terminalAttempts?.attempts?.[0]?.httpStatus, 502);
      assert.equal(terminalAttempts?.attempts?.[0]?.providerErrorCode, null,
        'a non-allowlisted provider code is never copied into telemetry');
      assert(terminalResult.summary.includes('may be outdated'),
        'the terminal failure marks the retained memory stale');
      assert(terminalResult.summary.includes('Retried decision after a structured-output failure'),
        'the terminal failure retains the last committed memory');
      assert(!JSON.stringify(terminalCheckpoint?.details).includes('SECRET'),
        'no raw provider text leaks into the terminal-failure report');

      // E03-B/C.1 R07 on the real host: retry exhaustion. maxAttempts 2 with
      // two consecutive allowlisted 502s: exactly two identical dispatches,
      // both attempts observed, no replacement memory, the stale Last Known
      // Good memory retained, terminal disposition rejected.
      faux.setResponses([
        fauxAssistantMessage('Work before the retry-exhaustion control.'),
        fauxAssistantMessage('More work before the retry-exhaustion control.'),
      ]);
      await session.prompt('Prepare the retry-exhaustion control.');
      await session.prompt('Continue towards the retry-exhaustion control.');
      semanticConfig(true, 2);
      const semanticRequestsBeforeExhaust = semanticRequests.length;
      const semanticEntriesBeforeExhaust = session.sessionManager.getBranch().filter(
        e => e.type === 'custom' && e.customType === semanticType).length;
      semanticQueue.push(
        { status: 502, reply: { error: { code: 'structured_output_failed',
          message: 'SECRET exhaust detail one' } } },
        { status: 502, reply: { error: { code: 'structured_output_failed',
          message: 'SECRET exhaust detail two' } } },
      );
      const exhausted = await session.compact('__pi_vcc__');
      assert.equal(semanticRequests.length, semanticRequestsBeforeExhaust + 2,
        'retry exhaustion dispatched exactly two attempts');
      const exhaustRequest1 = semanticRequests[semanticRequests.length - 2];
      const exhaustRequest2 = semanticRequests[semanticRequests.length - 1];
      assert.deepEqual(exhaustRequest1.body, exhaustRequest2.body,
        'the exhausted retry re-dispatched the identical request');
      const exhaustBranch = session.sessionManager.getBranch();
      const exhaustCheckpoint = exhaustBranch.findLast(e => e.type === 'compaction');
      assert.equal(exhaustCheckpoint?.details?.semanticCompaction?.status, 'failed');
      assert.equal(exhaustCheckpoint?.details?.semanticCompaction?.failureCode, 'http');
      assert.equal(exhaustCheckpoint?.details?.report?.semantic?.memory, 'stale');
      const exhaustAttempts = exhaustCheckpoint?.details?.report?.semanticAttempts;
      assert.equal(exhaustAttempts?.schemaVersion, 1);
      assert.equal(exhaustAttempts?.requestCount, 2);
      assert.equal(exhaustAttempts?.attempts?.length, 2);
      assert.equal(exhaustAttempts?.candidateDisposition, 'rejected');
      for (const [index, attempt] of exhaustAttempts.attempts.entries()) {
        assert.equal(attempt.ordinal, index + 1);
        assert.equal(attempt.outcome, 'request-failed');
        assert.equal(attempt.failureCode, 'http');
        assert.equal(attempt.httpStatus, 502);
        assert.equal(attempt.providerErrorCode, 'structured_output_failed');
        assert.equal(attempt.usage?.totalTokens, null);
      }
      assert.equal(session.sessionManager.getBranch().filter(
        e => e.type === 'custom' && e.customType === semanticType).length,
        semanticEntriesBeforeExhaust,
        'exhaustion appended no replacement memory');
      assert(exhausted.summary.includes('may be outdated'),
        'the exhausted sequence retains the stale memory marker');
      assert(exhausted.summary.includes('Retried decision after a structured-output failure'),
        'the exhausted sequence retains the last committed memory');
      assert(!JSON.stringify(exhaustCheckpoint?.details).includes('SECRET'),
        'no raw provider text leaks from the exhausted sequence');
      assert.equal(resolveProvenLkg(exhaustBranch, semanticType)?.decisions?.[0]?.id, 'decision-retry',
        'exhaustion leaves the last proven Last Known Good memory untouched');

      // E03-B/C.1 R08 negative controls for the independent host resolver:
      // an explicit deterministic report contradicts its own claimed semantic
      // success and must fail closed, while a terse historical record without
      // a mode stays eligible.
      const contradictoryBranch = [
        { type: 'custom', id: 'mem-contradictory', customType: semanticType,
          data: { schemaVersion: 1, updatedAt: '2026-01-01T00:00:00.000Z', goals: [], findings: [],
            decisions: [{ id: 'decision-contradictory', decision: 'Contradictory report memory',
              status: 'active', evidenceEntryIds: [] }],
            rejectedApproaches: [], openQuestions: [], blockers: [], preferences: [] } },
        { type: 'compaction', id: 'comp-contradictory', parentId: 'mem-contradictory',
          details: { compactor: 'pi-vcc', report: { schemaVersion: 1, mode: 'deterministic',
            semantic: { status: 'success', memory: 'fresh', failureCode: null } } } },
      ];
      assert.equal(resolveProvenLkg(contradictoryBranch, semanticType), null,
        'R08: a deterministic report never proves a semantic success');
      const terseBranch = [
        ...contradictoryBranch.slice(0, 1),
        { type: 'compaction', id: 'comp-terse', parentId: 'mem-contradictory',
          details: { compactor: 'pi-vcc', report: { schemaVersion: 1,
            semantic: { status: 'success', memory: 'fresh', failureCode: null } } } },
      ];
      assert.equal(resolveProvenLkg(terseBranch, semanticType)?.decisions?.[0]?.id, 'decision-contradictory',
        'R08: a terse historical record without a mode stays eligible');

      semanticConfig(false);
      faux.setResponses([
        fauxAssistantMessage('Deterministic continuation.'),
        fauxAssistantMessage('Ready for deterministic compaction.'),
      ]);
      await session.prompt('Disable the semantic pass for this fixture.');
      await session.prompt('Check deterministic fallback.');
      const beforeDisabledCalls = faux.state.callCount;
      await session.compact('__pi_vcc__');
      assert.equal(faux.state.callCount, beforeDisabledCalls);
      assert.equal(semanticRequests.length, 10,
        'disabled mode makes no semantic request (success, truncated, empty-candidate, abort, recovery, retry x2, terminal-error, retry-exhausted x2)');
      console.log(JSON.stringify({ semanticLifecycle: 'pass', pi: sdk.VERSION,
        requests: semanticRequests.length, outcomes: ['success', 'truncated', 'empty-candidate', 'abort-orphan', 'recovery', 'retry-success', 'terminal-error', 'retry-exhausted', 'disabled'] }));

      semanticConfig(true, 1, true);
      let firstId;
      const rule = 'Keep the synthetic provider active.';
      for (const turn of [1, 2, 3]) {
        faux.setResponses([fauxAssistantMessage('Acknowledged.'), fauxAssistantMessage('Checked.')]);
        await session.prompt(turn === 1 ? rule : 'Repeat the check.');
        await session.prompt('Confirm the result.');
        const source = session.sessionManager.getBranch().findLast(e =>
          e.type === 'message' && e.message.role === 'user' && JSON.stringify(e.message.content).includes(rule));
        assert(source);
        semanticReply = { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(turn > 1 ? {
          currentState: { summary: 'Still checking the provider.' }, changes: { add: [], release: [] },
        } : {
          schemaVersion: 1, updatedAt: '2026-01-01T00:00:00.000Z',
          goals: [{ id: 'g' + turn, text: 'Verify the provider', status: 'active',
            evidenceEntryIds: turn === 1 ? [source.id] : [] }],
          findings: [], decisions: [], rejectedApproaches: [], openQuestions: [], blockers: [], preferences: [],
          changes: { add: turn === 1 ? [{ scope: 'session', entryId: source.id, text: rule }] : [], release: [] },
        }) } }] };
        const result = await session.compact('__pi_vcc__');
        const history = session.sessionManager.getBranch();
        const cut = history.findLast(e => e.type === 'compaction');
        assert.equal(cut.details.updatePlan.mode, turn === 1 ? 'full' : 'delta');
        assert.equal(cut.details.fileIndex.schemaVersion, 1);
        assert.equal(semanticRequests.at(-1).body.response_format.json_schema.name,
          turn === 1 ? 'pi_vcc_semantic_memory' : 'pi_vcc_memory_delta');
        assert.equal(cut.details.report.semantic.memory, 'fresh');
        assert(result.summary.includes(rule));
        const state = cut.details.lifecycle;
        assert.equal(state.constraints[0].entryId, source.id);
        const goal = state.sources.find(s => s.category === 'goals');
        assert.deepEqual(goal.references, [{ entryId: source.id, role: 'user' }]);
        assert.equal(history.find(e => e.id === cut.parentId).data.goals[0].id, goal.id);
        firstId ??= goal.id;
        assert.equal(goal.id, firstId);
      }
      console.log(JSON.stringify({ e04Lifecycle: 'pass', checkpoints: 3 }));

      // The first adaptive Delta hits the length limit. Only the next cut
      // may grow, and must still use the last fresh E04 snapshot.
      const adaptiveConfig = JSON.parse(readFileSync(vccConfigPath, 'utf8'));
      adaptiveConfig.semanticCompaction.adaptiveBudget = { enabled: true, maxOutputTokens: 1024, maxTimeoutMs: 5000 };
      writeFileSync(vccConfigPath, JSON.stringify(adaptiveConfig));
      const successfulDelta = semanticReply;
      const beforeAdaptive = semanticRequests.length;
      for (const step of [0, 1]) {
        faux.setResponses([fauxAssistantMessage('Checking.'), fauxAssistantMessage('Checked again.')]);
        await session.prompt('Check the current state again.');
        await session.prompt('Report the check.');
        semanticReply = step === 0 ? {
          choices: [{ finish_reason: 'length', message: { content: '{' } }],
          usage: { prompt_tokens: 300, completion_tokens: 512, total_tokens: 812 },
        } : successfulDelta;
        const result = await session.compact('__pi_vcc__');
        const { details } = session.sessionManager.getBranch().findLast(e => e.type === 'compaction');
        const limit = step === 0 ? 512 : 1024;
        assert.equal(semanticRequests.length, beforeAdaptive + step + 1);
        assert.equal(semanticRequests.at(-1).body.max_tokens, limit);
        assert.equal(details.updatePlan.mode, 'delta');
        assert.equal(details.updatePlan.outputTokens, limit);
        assert.equal(details.updatePlan.adaptiveBudget.provider, 'pi1-offline');
        assert.equal(details.updatePlan.adaptiveBudget.reason, step === 0 ? 'initial' : 'truncated');
        assert.equal(details.budgetPlan.semanticMaxOutputTokens, limit);
        assert.equal(details.report.semantic.memory, step === 0 ? 'stale' : 'fresh');
        assert(result.summary.includes(rule));
      }
      semanticConfig(false);
      console.log(JSON.stringify({ e06Lifecycle: 'pass', deltaLimits: [512, 1024], requests: 2 }));
    } finally {
      writeFileSync(vccConfigPath, JSON.stringify({ overrideDefaultCompaction: true, debug: false, semanticCompaction: { enabled: false } }));
      if (semanticServer.listening) {
        semanticServer.closeAllConnections();
        await new Promise(ok => semanticServer.close(ok));
      }
    }

    // Test the actual ExtensionContext.compact callback path, rather than
    // directly invoking a mocked hook. Pi-core auto-compaction is disabled by
    // the in-memory settings; this isolates VCC's proactive request lifecycle.
    faux.setResponses([
      fauxAssistantMessage('First proactive fixture response.'),
      fauxAssistantMessage('Second proactive fixture response.'),
    ]);
    await session.prompt('Prepare synthetic threshold fixture.');
    await session.prompt('Continue synthetic threshold fixture.');
    // The preceding hybrid/deterministic fixtures also emit session_compact.
    // Wait out the real cooldown before arming this independent threshold
    // scenario; do not mock the clock or weaken the event-count assertion.
    await new Promise(ok => setTimeout(ok, 3100));
    const beforeProactiveCount = session.sessionManager.getBranch().filter(e => e.type === 'compaction').length;
    const beforeProactiveEvents = events.filter(e => e.type === 'session_compact').length;
    writeFileSync(vccConfigPath, JSON.stringify({
      overrideDefaultCompaction: true, debug: false,
      globalThreshold: { compactAtTokens: 1 },
      semanticCompaction: { enabled: false },
    }));
    const beforeProactiveCalls = faux.state.callCount;
    faux.setResponses([fauxAssistantMessage('Clean completion above configured threshold.')]);
    await session.prompt('Trigger one proactive deterministic compaction.');
    const deadline = Date.now() + 5000;
    while (events.filter(e => e.type === 'session_compact').length === beforeProactiveEvents && Date.now() < deadline) {
      await new Promise(ok => setTimeout(ok, 20));
    }
    await session.waitForIdle();
    assert.equal(events.filter(e => e.type === 'session_compact').length, beforeProactiveEvents + 1,
      'one actual proactive session_compact event');
    assert.equal(session.sessionManager.getBranch().filter(e => e.type === 'compaction').length, beforeProactiveCount + 1);
    assert.equal(session.sessionManager.getBranch().findLast(e => e.type === 'compaction')?.details?.compactor, 'pi-vcc');
    assert.equal(faux.state.callCount, beforeProactiveCalls + 1, 'no extra native inference during proactive compaction');
    const proactiveReport = session.sessionManager.getBranch().findLast(e => e.type === 'compaction')?.details?.report;
    assert.equal(proactiveReport?.triggerHint, 'vcc-request-pending');
    assert.equal(proactiveReport?.semantic?.status, 'disabled');
    assert.equal(proactiveReport?.semantic?.httpRequests, 0);
    writeFileSync(vccConfigPath, JSON.stringify({ overrideDefaultCompaction: true, debug: false, semanticCompaction: { enabled: false } }));
    console.log(JSON.stringify({ proactiveLifecycle: 'pass', pi: sdk.VERSION, compactions: 1 }));

    await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'reload' });
    assert(events.some(e => e.type === 'session_shutdown'));
    assert.deepEqual(errors, []);
    session.dispose();
    assert.throws(() => api.getActiveTools(), /stale|inactive|invalid/i);
    await loader.reload();
    assert.deepEqual(loader.getExtensions().errors, []);
    ({ session } = await sdk.createAgentSession({ cwd: root, agentDir, modelRuntime, model: modelRuntime.getModel('pi1-offline', 'test'), resourceLoader: loader, settingsManager, sessionManager: sdk.SessionManager.inMemory(root) }));
    await session.bindExtensions({});
    assert(session.getActiveToolNames().includes(readName), 'reload preserves the loadout');
    assert(!session.getActiveToolNames().includes('probe_echo'));
    await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
    console.log(JSON.stringify({ repo: manifest.name, pi: sdk.VERSION, hostEntry, localSdkUrl, registrations: { handlers: owned.handlers.size, commands: owned.commands.size, tools: owned.tools.size }, nestedCalls: calls.length }));
  } finally {
    session?.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
