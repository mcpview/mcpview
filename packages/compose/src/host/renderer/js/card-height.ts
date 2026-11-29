import { COMPOSE_VERSION, MCP_APPS_PROTOCOL_VERSION } from "../../../version.ts";
import { generateIntrinsicLayoutFunction } from "./intrinsic-layout.ts";

/**
 * Connect the generated dashboard to its enclosing MCP Apps host as an App.
 *
 * Viewer reports size the board at once, even while the handshake is pending,
 * and a plain iframe that never replies keeps working. A host that explicitly
 * refuses `ui/initialize` (an error reply or another protocol version) is
 * logged as `{ code: "CARD_HANDSHAKE_FAILED", expected, received }`; the board
 * then fills its frame again (`data-compose-card-refused`) and ignores later
 * viewer reports for sizing. ChatGPT's `notifyIntrinsicHeight` keeps the card
 * sized regardless.
 */
export function generateCardHeightScript(): string {
  return `
    (() => {
      const host = window.parent;
      if (!host || host === window) return;
      const board = document.querySelector('#container[data-compose-board]');
      if (!board) return;
      ${generateIntrinsicLayoutFunction()}

      const initializeId = 'compose-card-initialize';
      const protocolVersion = '${MCP_APPS_PROTOCOL_VERSION}';
      let hostOrigin;
      let lastHeight;
      const send = (message) => host.postMessage(
        { jsonrpc: '2.0', ...message }, hostOrigin && hostOrigin !== 'null' ? hostOrigin : '*'
      );
      function heightChannel() {
        if (hostOrigin !== undefined) {
          return (height) => send({ method: 'ui/notifications/size-changed', params: { height } });
        }
        if (typeof window.openai?.notifyIntrinsicHeight === 'function') {
          return (height) => window.openai.notifyIntrinsicHeight(height);
        }
        return undefined;
      }
      function reportHeight() {
        const notify = heightChannel();
        if (!notify) return;
        if (board.hasAttribute('data-compose-card-refused')) {
          // ChatGPT's bridge arrived after the refusal: it sizes the card.
          board.removeAttribute('data-compose-card-refused');
          observer.observe(board, { box: 'border-box' });
        }
        enterIntrinsicLayout(board);
        // The viewport still has the previous height while a row disappears.
        // The grid's border box includes the skeleton, row gaps and padding.
        const height = Math.ceil(board.getBoundingClientRect().height);
        if (!Number.isFinite(height) || height < 0 || height === lastHeight) return;
        notify(height);
        lastHeight = height;
      }
      const observer = new ResizeObserver(reportHeight);
      // An explicit refusal hands the board back to its frame, unless
      // ChatGPT's height bridge still sizes the card.
      function refuseCard() {
        if (heightChannel()) return;
        observer.disconnect();
        window.removeEventListener('message', onHostMessage);
        board.setAttribute('data-compose-card-refused', '');
        board.removeAttribute('data-compose-intrinsic');
        for (const viewer of Array.from(board.children ?? [])) {
          viewer.style?.removeProperty?.('--compose-native-height');
          viewer.style?.removeProperty?.('--compose-template-height');
        }
        board.dispatchEvent(new Event('compose-layout-intrinsic'));
      }
      function onHostMessage(event) {
        const msg = event.data;
        if (event.source !== host || msg?.jsonrpc !== '2.0') return;
        if (hostOrigin === undefined) {
          if (msg.id !== initializeId) return;
          const received = msg.result?.protocolVersion;
          if (received !== protocolVersion) {
            console.warn('[mcp-compose] Card height handshake failed', {
              code: 'CARD_HANDSHAKE_FAILED',
              expected: protocolVersion,
              received: typeof received === 'string' ? received : null,
              ...(msg.error ? { error: msg.error } : {})
            });
            refuseCard();
            return;
          }
          hostOrigin = event.origin;
          send({ method: 'ui/notifications/initialized' });
          lastHeight = undefined;
          reportHeight();
        } else if (event.origin === hostOrigin && msg.method === 'ui/resource-teardown' && msg.id != null) {
          observer.disconnect();
          window.removeEventListener('message', onHostMessage);
          window.removeEventListener('openai:set_globals', reportHeight);
          send({ id: msg.id, result: {} });
        }
      }
      window.addEventListener('message', onHostMessage);
      window.addEventListener('openai:set_globals', reportHeight);
      observer.observe(board, { box: 'border-box' });
      send({ id: initializeId, method: 'ui/initialize', params: {
        appInfo: { name: 'mcp-compose', version: '${COMPOSE_VERSION}' },
        appCapabilities: {}, protocolVersion
      } });
    })();`;
}
