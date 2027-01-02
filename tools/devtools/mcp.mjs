import { createHash } from 'node:crypto';

// Stateless Streamable HTTP. Each POST is one JSON-RPC message. Sessions
// identify open browser roots, independently of the MCP transport.
const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];
const string = { type: 'string', minLength: 1 };
const index = { type: 'integer', minimum: -1 };
const properties = {
  trace: { ...string, pattern: '^[a-f0-9]{32}$' },
  cursor: { type: 'integer', minimum: 0 },
  startSeq: { type: 'integer', minimum: 0 },
  limit: { type: 'integer', minimum: 1, maximum: 32 },
  ms: { type: 'integer', minimum: 0, maximum: 3000 },
  session: string, path: string, tag: string, seq: index, from: index, since: index,
  timeout: { type: 'integer', minimum: 1, maximum: 30000 },
  message: { type: 'object' },
};

function tool(name, description, required = [], optional = []) {
  if (name !== 'list_sessions') required.unshift('session');
  return {
    name, description,
    inputSchema: {
      type: 'object', additionalProperties: false, required,
      properties: Object.fromEntries([...required, ...optional].map(k => [k, properties[k]])),
    },
  };
}

const selection = ['trace', 'seq'];
const page = [...selection, 'cursor', 'limit'];
const faults = new Set(['simulate_latency', 'simulate_loss', 'disconnect']);
const tools = [
  { ...tool('export_regression', 'Return a sanitized local Orders regression recording. No writes or dispatch.', [], selection),
    annotations: { readOnlyHint: true, openWorldHint: false } },
  tool('get_trace', 'Orders interactions newest first, absolute startSeq polling, or events for one trace or seq.', [], [...page, 'startSeq']),
  tool('explain_render', 'Observed Orders render or skip, dependencies and keyed changes.', [], page),
  tool('explain_command', 'Orders admission, server outcome, acknowledgement and recovery.', [], page),
  tool('get_network_patches', 'Orders transport and public projection changes.', [], page),
  tool('get_performance', 'Orders bytes, queue and frame samples by host.', [], page),
  tool('simulate_latency', 'Delay isolated Orders deliveries in ms. Zero clears delay.', ['ms']),
  tool('simulate_loss', 'Lose the next isolated Orders response.'),
  tool('disconnect', 'Disconnect the isolated live Orders socket.'),
  tool('list_sessions', 'List connected page roots and their session IDs.'),
  tool('list_instances', 'List instance paths, optionally at an entry.', [], ['seq']),
  tool('list_entries', 'List deliveries, optionally matching a path and message tag.', [], ['path', 'tag']),
  tool('count_entries', 'Count matching deliveries.', [], ['path', 'tag']),
  tool('get_entry', 'Read an entry and its command runs.', ['seq']),
  tool('get_chain', 'Follow the original delivery through command results.', ['seq']),
  tool('get_state', 'Read live or recomputed Model, props and store reads. -1 is initial.', [], ['path', 'seq']),
  tool('diff_state', 'Compare state to the previous entry or from (-1 is initial).', ['seq'], ['from', 'path']),
  tool('show_entry', 'Paint a historical entry and hold incoming deliveries.', ['seq']),
  tool('resume', 'Return to live state and deliver held messages in order.'),
  tool('message_schema', 'Read the JSON Schema derived from the message type.', [], ['path']),
  tool('wait_commands', 'Wait for runs started after since to settle. Timeout in ms (default 5000).',
    ['since'], ['timeout']),
  tool('dispatch', 'Send a typed message if explicitly enabled on the server.', ['message'], ['path']),
];

function valid(schema, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false;
  if (schema.required.some(k => !Object.hasOwn(args, k))) return false;
  return Object.entries(args).every(([name, value]) => {
    if (!Object.hasOwn(schema.properties, name)) return false;
    const field = schema.properties[name];
    switch (field.type) {
      case 'string': return typeof value === 'string' && value.length >= field.minLength &&
        (!field.pattern || new RegExp(field.pattern).test(value));
      case 'integer': return Number.isSafeInteger(value) && value >= field.minimum &&
        (field.maximum === undefined || value <= field.maximum);
      case 'object': return value && typeof value === 'object' && !Array.isArray(value);
    }
  });
}

export async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new RangeError('Body too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

export async function mcp(req, res, sessions, allowDispatch, allowFaults) {
  const end = status => res.writeHead(status).end();
  if ('origin' in req.headers) return end(403);
  if (req.method !== 'POST') return res.writeHead(405, { Allow: 'POST' }).end();
  const version = req.headers['mcp-protocol-version'];
  if (version && !versions.includes(version)) return end(400);
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return end(415);
  let id = null;
  const send = body => res.writeHead(200, { 'Content-Type': 'application/json' })
    .end(JSON.stringify({ jsonrpc: '2.0', id, ...body }));
  const error = (code, message) => send({ error: { code, message } });
  let input;
  try {
    input = await readJson(req);
  } catch (e) {
    if (e instanceof RangeError) return end(413);
    return error(-32700, 'Parse error');
  }
  if (input?.jsonrpc !== '2.0' || typeof input.method !== 'string') return error(-32600, 'Invalid request');
  if (!Object.hasOwn(input, 'id')) return end(202);
  if (!Number.isSafeInteger(input.id) && typeof input.id !== 'string') return error(-32600, 'Invalid request ID');
  id = input.id;
  const { method, params } = input;
  if (method === 'initialize') {
    const requested = params?.protocolVersion;
    return send({ result: {
      protocolVersion: versions.includes(requested) ? requested : versions[0],
      capabilities: { tools: {} }, serverInfo: { name: 'flick-ui', version: '0.1.0' },
    } });
  }
  if (method === 'ping') return send({ result: {} });
  if (method === 'tools/list') return send({ result: { tools } });
  if (method !== 'tools/call') return error(-32601, 'Method not found');
  const spec = tools.find(t => t.name === params?.name);
  const args = params?.arguments ?? {};
  if (!spec || !valid(spec.inputSchema, args)) return error(-32602, 'Unknown tool or invalid arguments');
  try {
    if (spec.name === 'dispatch' && !allowDispatch) throw new Error('Dispatch disabled');
    const digest = createHash('sha256').update(req.headers['x-flick-inspect'] ?? '').digest('hex');
    const visible = client => !client.pair || client.pair === digest;
    const client = sessions.get(args.session);
    if (spec.name !== 'list_sessions' && (!client || !visible(client))) throw new Error('Unknown session');
    if (spec.name === 'export_regression' && !client.pair) throw new Error('Orders pairing required');
    if (faults.has(spec.name) && (!allowFaults || !client.pair)) throw new Error('Faults disabled');
    const data = spec.name === 'list_sessions'
      ? [...sessions].filter(([, client]) => visible(client)).map(([session, client]) => ({ session, root: client.root }))
      : await client.call(spec.name, args);
    if (data === undefined) throw new Error('Unknown session');
    return send({ result: { content: [{ type: 'text', text: JSON.stringify(data) }] } });
  } catch (e) {
    return send({ result: { isError: true, content: [{ type: 'text', text: e.message }] } });
  }
}
