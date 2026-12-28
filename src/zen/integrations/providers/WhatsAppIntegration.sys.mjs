// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import {
  ZenIntegrationError,
  nsZenIntegration,
} from "resource:///modules/zen/integrations/ZenIntegration.sys.mjs";

/**
 * The latest chats of WhatsApp Web. Messages are end-to-end encrypted and only
 * the page has the keys, so they are read off the running page.
 */
export class nsZenWhatsAppIntegration extends nsZenIntegration {
  static type = "whatsapp";
  static kind = "chats";

  /** The actor in the page the chats were last read from. */
  #page = null;

  static matches(uri) {
    return uri.host === "web.whatsapp.com";
  }

  get displayName() {
    return "WhatsApp";
  }

  get iconURL() {
    return "chrome://browser/content/zen-images/favicons/whatsapp.svg";
  }

  async fetchItems() {
    // This includes the container, and no private window shares it.
    const { origin } = Services.scriptSecurityManager.createContentPrincipal(
      this.uri,
      { userContextId: this.userContextId }
    );
    // With window sync, the page can be in another window's copy of the tab.
    for (const window of Services.wm.getEnumerator("navigator:browser")) {
      for (const tab of window.gBrowser?.tabs ?? []) {
        // Asking a tab that is not loaded for its page would load it.
        const page =
          tab.linkedPanel &&
          tab.linkedBrowser.browsingContext?.currentWindowGlobal;
        if (page?.documentPrincipal.origin !== origin) {
          continue;
        }
        // Lets the page draw while it is hidden.
        window.gBrowser.warmupTab(tab);
        this.#page = page.getActor("ZenWhatsApp");
        const chats = await this.#page.sendQuery("ZenWhatsApp:Read");
        if (chats.length) {
          // Keeps the messages out of the state file, which is not encrypted.
          return Object.assign(chats, { toJSON: () => [] });
        }
      }
    }
    throw new ZenIntegrationError("sign-in");
  }

  open(item) {
    // For WhatsApp itself, it is enough that its tab was selected.
    if (!item.url) {
      this.#page.sendAsyncMessage("ZenWhatsApp:Open", item);
    }
  }
}
