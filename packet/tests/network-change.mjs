// For the tests of what happens when the machine's network changes under a page (walkthrough-kit.mjs's
// throughNetworkChanges, checks/watch.mts's againOnNetworkChange). Playwright can't make Chromium fail a request
// with ERR_NETWORK_CHANGED, so a request the test picks is dropped as a reset connection, and that real failure is
// renamed on its way to the page's listeners: everything else is the real browser.

export const NETWORK_CHANGED_TEXT = 'net::ERR_NETWORK_CHANGED';

/**
 * Playwright's `chromium`, but every request `lose(url, n)` says yes to is lost as if the machine's network had
 * changed (n counts all the requests so far, from 1). `launcher.lost` are the addresses lost, in order.
 */
export function losingRequests(chromium, lose) {
  const launcher = {
    requests: 0,
    lost: [],
    async launch(options) {
      const browser = await chromium.launch(options);
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (contextOptions) => {
        const context = await newContext(contextOptions);
        await context.route('**/*', (route) => {
          const url = route.request().url();
          launcher.requests += 1;
          if (!lose(url, launcher.requests)) return route.continue();
          launcher.lost.push(url);
          return route.abort('connectionreset');
        });
        const newPage = context.newPage.bind(context);
        context.newPage = async () => {
          const page = await newPage();
          const on = page.on.bind(page);
          page.on = (event, handler) => on(event, event !== 'requestfailed' ? handler : (request) => {
            if (/ERR_CONNECTION_RESET/.test(request.failure()?.errorText ?? '')) request.failure = () => ({ errorText: NETWORK_CHANGED_TEXT });
            return handler(request);
          });
          // A page whose own address was the request lost: goto throws it, under the same name.
          const goto = page.goto.bind(page);
          page.goto = (url, gotoOptions) => goto(url, gotoOptions).catch((error) => {
            if (/ERR_CONNECTION_RESET/.test(error.message)) error.message = error.message.replace('net::ERR_CONNECTION_RESET', NETWORK_CHANGED_TEXT);
            throw error;
          });
          return page;
        };
        return context;
      };
      return browser;
    },
  };
  return launcher;
}
