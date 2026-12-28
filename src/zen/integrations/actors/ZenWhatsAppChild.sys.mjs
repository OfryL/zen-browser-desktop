// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import {
  chatNames,
  isUnreadChat,
  rowOfChat,
  withoutDirectionMarks,
} from "resource:///modules/zen/integrations/ZenWhatsAppChats.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** More chats, and more of each message, than a glance takes in. */
const MAX_CHATS = 50;
const MAX_TEXT_LENGTH = 300;

/** How long a tab that was just selected gets to show its page. */
const VISIBLE_TIMEOUT_MS = 5000;

/** How far down the chat list to look for a row: some 300 chats. */
const MAX_SCREENFULS = 30;

/** The frames the chat list can take to draw the rows it scrolled to. */
const FRAMES_TO_DRAW = 5;

function resultOf(request) {
  return new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });
}

/**
 * An element's text as it reads on screen, where emoji are images and icons
 * say nothing.
 *
 * @param {Node} node
 * @returns {string}
 */
function readableText(node) {
  if (node.nodeType === node.TEXT_NODE) {
    return node.data;
  }
  if (node.localName === "svg") {
    return "";
  }
  if (node.localName === "img") {
    return node.alt;
  }
  return Array.from(node.childNodes, readableText).join("");
}

/**
 * Reads the unread chats out of WhatsApp Web, and opens one of them. It only
 * looks at what the page already has: nothing is sent, and no chat is marked
 * as read until it is opened.
 *
 * The page's database knows every chat but keeps the messages encrypted. The
 * messages are read off the chat list, which draws the rows in view only.
 */
export class ZenWhatsAppChild extends JSWindowActorChild {
  receiveMessage({ name, data }) {
    switch (name) {
      case "ZenWhatsApp:UnreadChats":
        return this.#unreadChats();
      case "ZenWhatsApp:OpenChat":
        return this.#openChat(data);
    }
    return null;
  }

  /**
   * @returns {Promise<object[] | null>} The unread chats, latest first, or
   *   null while the page shows no chats: signed out, starting up, in use in
   *   another window, or behind WhatsApp's own lock screen, which has to keep
   *   them out of the panel as well.
   */
  async #unreadChats() {
    if (!this.document.getElementById("side")) {
      return null;
    }
    const chats = await this.#withTables(async tables => {
      const latest = Array.from(await resultOf(tables.chat.getAll()))
        .filter(chat => isUnreadChat(chat))
        .sort((a, b) => b.t - a.t)
        .slice(0, MAX_CHATS);
      return Promise.all(
        latest.map(async chat => ({
          chat,
          group: await this.#row(tables["group-metadata"], chat.id),
          contacts: await this.#contactsOf(chat, tables.contact),
        }))
      );
    });
    const rows = this.#rows();
    return (
      chats
        // A community is not a chat, only the groups inside it are.
        .filter(({ group }) => !group?.isParentGroup)
        .map(({ chat, group, contacts }) => {
          const names = chatNames(chat, { group, contacts });
          const unread = chat.unreadCount;
          const row = rowOfChat(rows, { names, unread });
          return {
            id: chat.id,
            names,
            title: row?.title ?? names[0] ?? "",
            ...this.#lastMessage(row),
            unread,
            time: chat.t * 1000,
          };
        })
    );
  }

  /**
   * Opens a chat the way a click on its row does. Loading its link instead
   * would take WhatsApp through its whole start.
   *
   * @param {{id: string, names: string[]}} chat
   */
  async #openChat({ id, names }) {
    if (!(await this.#becomesVisible())) {
      return;
    }
    const chat = await this.#withTables(({ chat: table }) =>
      this.#row(table, id)
    );
    const row = await this.#findRow({ names, unread: chat?.unreadCount ?? 0 });
    if (!row) {
      return;
    }
    row.element.scrollIntoView({ block: "nearest" });
    const target = row.element.querySelector("span[title]");
    for (const type of ["mousedown", "mouseup", "click"]) {
      target.dispatchEvent(
        new this.contentWindow.MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          view: this.contentWindow,
        })
      );
    }
  }

  /**
   * The tab was only just selected, and a hidden page draws no rows. One that
   * stays hidden is left alone: a chat that opened there later on would be
   * marked as read without anyone looking at it.
   *
   * @returns {Promise<boolean>}
   */
  async #becomesVisible() {
    const { document } = this;
    if (document.visibilityState !== "visible") {
      await new Promise(resolve => {
        document.addEventListener("visibilitychange", resolve, { once: true });
        lazy.setTimeout(resolve, VISIBLE_TIMEOUT_MS);
      });
    }
    return document.visibilityState === "visible";
  }

  // The database
  // ------------
  /**
   * @param {(tables: Record<string, IDBObjectStore>) => Promise<any>} read
   * @returns {Promise<any>} What `read` made of WhatsApp's tables.
   */
  async #withTables(read) {
    const request = this.contentWindow.indexedDB.open("model-storage");
    // Without a database there is nothing to read, and leaving an empty one
    // behind would trip WhatsApp's own setup.
    request.addEventListener("upgradeneeded", () =>
      request.transaction.abort()
    );
    const database = await resultOf(request);
    try {
      const names = ["chat", "contact", "group-metadata"];
      const transaction = database.transaction(names);
      return await read(
        Object.fromEntries(
          names.map(name => [name, transaction.objectStore(name)])
        )
      );
    } finally {
      // A connection left open would hold up WhatsApp's next upgrade.
      database.close();
    }
  }

  #row(table, key) {
    return key ? resultOf(table.get(key)) : null;
  }

  /**
   * A person can have a row for their private id and one for their number,
   * with the saved name on either.
   *
   * @param {object} chat
   * @param {IDBObjectStore} table
   * @returns {Promise<object[]>}
   */
  async #contactsOf(chat, table) {
    const contacts = await Promise.all([
      this.#row(table, chat.id),
      this.#row(table, chat.accountLid),
    ]);
    const { phoneNumber } =
      contacts.find(contact => contact?.phoneNumber) ?? {};
    contacts.push(await this.#row(table, phoneNumber));
    return contacts.filter(Boolean);
  }

  // The chat list
  // -------------
  #rows() {
    return Array.from(
      this.document.querySelectorAll('#pane-side [role="row"]'),
      element => {
        const title = element.querySelector("span[title]");
        const count = element.querySelector(
          '[data-testid="icon-unread-count"]'
        );
        return {
          element,
          title: withoutDirectionMarks(title?.title ?? "").trim(),
          unread: count ? parseInt(count.textContent, 10) : 0,
        };
      }
    );
  }

  /**
   * The last message on a chat's row. In a group the sender comes first, in
   * elements of their own; the message itself is whole in the title.
   *
   * @param {{element: Element} | null} row
   * @returns {{author: string, text: string}} Both empty when the row is not
   *   drawn, or says that someone is typing instead.
   */
  #lastMessage(row) {
    const status = row?.element.querySelector(
      '[data-testid="last-msg-status"]'
    );
    if (!status?.lastChild) {
      return { author: "", text: "" };
    }
    let text = withoutDirectionMarks(status.title).trim();
    text ||= readableText(status.lastChild).trim();
    const icon = status.querySelector('[data-testid="chat-msg-symbol"] title');
    if (text && icon?.textContent.includes("voice")) {
      // The text of a voice message is nothing but its length.
      text = `🎤 ${text}`;
    }
    const author = Array.from(status.childNodes)
      .slice(0, -1)
      .map(readableText)
      .join("")
      // "Dana reacted ❤ to:" opens a quote that the title does not close.
      .replace(/"$/, "")
      .trim();
    return { author, text: text.slice(0, MAX_TEXT_LENGTH) };
  }

  /**
   * Finds a chat's row, walking down the list from the top when it is out of
   * view. A list without it goes back to where it was.
   *
   * @param {{names: string[], unread: number}} chat
   * @returns {Promise<object | null>}
   */
  async #findRow(chat) {
    const list = this.document.getElementById("pane-side");
    let row = rowOfChat(this.#rows(), chat);
    if (row || !list) {
      return row;
    }
    const { clientHeight, scrollHeight, scrollTop } = list;
    const end = Math.min(scrollHeight, clientHeight * MAX_SCREENFULS);
    for (let top = 0; !row && top < end; top += clientHeight) {
      list.scrollTop = top;
      for (let frame = 0; !row && frame < FRAMES_TO_DRAW; frame++) {
        await new Promise(resolve =>
          this.contentWindow.requestAnimationFrame(resolve)
        );
        row = rowOfChat(this.#rows(), chat);
      }
    }
    if (!row) {
      list.scrollTop = scrollTop;
    }
    return row;
  }
}
