// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { setTimeout } from "resource://gre/modules/Timer.sys.mjs";

/** Enough for the latest five below the three that can be pinned on top. */
const MIN_CHATS = 8;

/**
 * An element's text as it reads on screen, where emoji are images. Of the
 * icons, a voice message's and the ticks of the user's own messages count.
 *
 * @param {Node} node
 * @returns {string}
 */
function textOf(node) {
  if (node.localName === "svg") {
    const icon = node.textContent;
    if (icon.includes("voice")) {
      return "🎤 ";
    }
    return /(delivered|read)$/.test(icon) ? "✓ " : "";
  }
  return node.alt ?? node.data ?? Array.from(node.childNodes, textOf).join("");
}

/**
 * @param {Element} row
 * @returns {object} The chat on a row of the chat list, as the panel shows it.
 */
function chatOf(row) {
  const text = selector => {
    const element = row.querySelector(selector);
    return element && textOf(element);
  };
  const unread = text('[data-testid="icon-unread-count"]');
  // The whole line where there is one, as a draft is no last message.
  const message = text(
    '[data-testid="cell-frame-secondary"] > div, [data-testid="last-msg-status"]'
  );
  return {
    sender: row.querySelector("span[title]")?.title,
    // Not empty even without a message, which would be a missing subject.
    title: message || " ",
    age: text('[data-testid="chat-list-timestamp"]'),
    // A chat that was marked as unread by hand has no number.
    unread: unread === "" ? "•" : unread,
  };
}

/**
 * Reads the latest chats off WhatsApp Web's chat list, and opens one of them.
 */
export class ZenWhatsAppChild extends JSWindowActorChild {
  receiveMessage({ name, data }) {
    return name === "ZenWhatsApp:Open" ? this.#open(data) : this.#read();
  }

  get #rows() {
    return Array.from(
      this.document.querySelectorAll("#pane-side [role=row]:has(span[title])")
    );
  }

  /**
   * @returns {Promise<object[]>} The latest chats, and the unread ones that
   *   are drawn below them. None while signed out, locked or starting.
   */
  async #read() {
    const list = this.document.getElementById("pane-side");
    const search = this.document.querySelector("#side input");
    // A hidden page is behind with its drawing until its tab is hovered, and
    // the list only draws the rows around where it is scrolled to.
    for (let i = 0; list && this.document.hidden && i < 10; i++) {
      // A search that was left open is closed. Its results stay for a moment.
      const wait = search?.value ? 1000 : 200;
      search?.setUserInput("");
      list.scrollTop = 0;
      await new Promise(resolve => setTimeout(resolve, wait));
      if (this.#rows[0]?.querySelector('[data-chatlist-index="0"]')) {
        break;
      }
    }
    return this.#rows
      .map(chatOf)
      .filter((chat, index) => index < MIN_CHATS || chat.unread);
  }

  /**
   * Opens a chat the way pressing its row does.
   *
   * @param {object} chat
   */
  #open(chat) {
    const rows = this.#rows.filter(row => chatOf(row).sender === chat.sender);
    // Two chats can go by the same name.
    const row = rows.find(r => chatOf(r).title === chat.title) ?? rows[0];
    const name = row?.querySelector("span[title]");
    for (const type of ["mousedown", "mouseup", "click"]) {
      name?.dispatchEvent(
        new this.contentWindow.MouseEvent(type, { bubbles: true })
      );
    }
  }
}
