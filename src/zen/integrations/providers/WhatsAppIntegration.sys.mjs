// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import {
  ZenIntegrationError,
  nsZenIntegration,
} from "resource:///modules/zen/integrations/ZenIntegration.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const ANSWER_TIMEOUT_MS = 5000;

/**
 * The unread chats of WhatsApp Web.
 *
 * There is no address to fetch them from: messages reach the page encrypted
 * and only the page has the keys. So they are read from the page itself,
 * which has to be running, through the ZenWhatsApp actor.
 */
export class nsZenWhatsAppIntegration extends nsZenIntegration {
  static type = "whatsapp";
  static kind = "chats";
  static readsTab = true;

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
    for (const { actor } of this.#pages()) {
      const chats = await this.#unreadChats(actor);
      if (chats) {
        return chats;
      }
    }
    throw new ZenIntegrationError("sign-in");
  }

  /**
   * Shows a chat, or WhatsApp itself for an item without an id. A page that
   * is running is left where it is.
   *
   * @param {object} item
   * @param {MozTabbrowserTab} tab
   */
  open(item, tab) {
    // With window sync the page may still be on its way over from another
    // window's copy of the tab, which has the same id.
    const page = this.#pages().find(
      ({ tab: other }) => other === tab || (tab.id && other.id === tab.id)
    );
    if (!page) {
      this.loadInTab(tab, this.homeUrl);
    } else if (item.id) {
      const { id, names } = item;
      page.actor.sendAsyncMessage("ZenWhatsApp:OpenChat", { id, names });
    }
  }

  /**
   * @returns {{tab: MozTabbrowserTab, actor: JSWindowActorParent}[]} The tabs
   *   of any window that have WhatsApp loaded in this container.
   */
  #pages() {
    const pages = [];
    for (const window of Services.wm.getEnumerator("navigator:browser")) {
      for (const tab of window.gBrowser?.tabs ?? []) {
        // Asking a tab that is not loaded for its page would load it.
        const page =
          tab.linkedPanel &&
          tab.linkedBrowser.browsingContext?.currentWindowGlobal;
        if (!page?.documentURI.schemeIs("https")) {
          continue;
        }
        const { userContextId, privateBrowsingId } =
          page.documentPrincipal.originAttributes;
        if (
          userContextId === this.userContextId &&
          !privateBrowsingId &&
          this.constructor.matches(page.documentURI)
        ) {
          pages.push({ tab, actor: page.getActor("ZenWhatsApp") });
        }
      }
    }
    return pages;
  }

  /**
   * @param {JSWindowActorParent} actor
   * @returns {Promise<object[] | null>} What the page answers, given up on
   *   when it hangs so that the panel can say so and be tried again.
   */
  async #unreadChats(actor) {
    let timer;
    const timeout = new Promise((_resolve, reject) => {
      timer = lazy.setTimeout(
        () => reject(new ZenIntegrationError("failed", "No answer in time")),
        ANSWER_TIMEOUT_MS
      );
    });
    try {
      return await Promise.race([
        actor.sendQuery("ZenWhatsApp:UnreadChats"),
        timeout,
      ]);
    } finally {
      lazy.clearTimeout(timer);
    }
  }
}
