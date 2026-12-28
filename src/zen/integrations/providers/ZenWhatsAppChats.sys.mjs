// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

/** The level of a business whose name WhatsApp checked itself. */
const VERIFIED_HIGH = 2;

/** The marks WhatsApp wraps around text to keep its direction. */
const DIRECTION_MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

export function withoutDirectionMarks(text) {
  return text.replace(DIRECTION_MARKS, "");
}

/**
 * Whether a chat is unread by the rule WhatsApp uses for the count in its
 * tab's title: archived and locked chats never are, muted ones only when a
 * group mentions the user.
 *
 * @param {object} chat - A row of WhatsApp's `chat` table.
 * @param {number} [now]
 * @returns {boolean}
 */
export function isUnreadChat(chat, now = Date.now()) {
  if (
    !(chat.unreadCount > 0) ||
    chat.archive ||
    chat.isLocked ||
    // Channels and status updates share the table with the chats.
    chat.id.endsWith("@newsletter") ||
    chat.id === "status@broadcast"
  ) {
    return false;
  }
  const { muteExpiration } = chat;
  const muted = muteExpiration === -1 || muteExpiration * 1000 > now;
  return !muted || !!chat.unreadMentionsOfMe?.length;
}

/**
 * The titles WhatsApp may give a chat, the likeliest first. The name people
 * choose for themselves comes last and with a tilde, as it does on WhatsApp:
 * a stranger can pick any name, so it must not read like a saved contact.
 *
 * @param {object} chat - A row of the `chat` table.
 * @param {object} [details]
 * @param {object | null} [details.group] - Its `group-metadata` row.
 * @param {object[]} [details.contacts] - The `contact` rows of the person.
 * @returns {string[]}
 */
export function chatNames(chat, { group = null, contacts = [] } = {}) {
  if (chat.id.endsWith("@g.us")) {
    return [group?.subject, chat.name].filter(Boolean);
  }
  if (chat.id === "0@c.us") {
    return ["WhatsApp"];
  }
  const every = (field, wanted = () => true) =>
    contacts
      .filter(wanted)
      .map(contact => contact[field])
      .filter(Boolean);
  return [
    ...every("name"),
    ...every(
      "verifiedName",
      contact => contact.verifiedLevel === VERIFIED_HIGH
    ),
    ...every("username").map(username => `@${username}`),
    ...[chat.id, ...every("phoneNumber")]
      .filter(id => id.endsWith("@c.us"))
      .map(id => `+${id.split("@")[0]}`),
    ...every("displayNameLID"),
    ...every("pushname").map(pushname => `~${pushname}`),
  ];
}

function isSameName(name, title) {
  if (name.startsWith("+") && title.startsWith("+")) {
    // The page spaces phone numbers the way their country writes them.
    return name.replace(/\D/g, "") === title.replace(/\D/g, "");
  }
  return name === title;
}

/**
 * Finds a chat among the rows the page has drawn. Rows carry no id, so the
 * title and the unread count have to match, and only one row may.
 *
 * @param {{title: string, unread: number}[]} rows - `unread` is NaN when the
 *   page writes numbers in digits other than ours.
 * @param {{names: string[], unread: number}} chat
 * @returns {object | null}
 */
export function rowOfChat(rows, { names, unread }) {
  // The page writes "999+" from a thousand on.
  const count = Math.min(unread, 999);
  const matches = rows.filter(
    row =>
      (Number.isNaN(row.unread) || row.unread === count) &&
      names.some(name =>
        isSameName(withoutDirectionMarks(name).trim(), row.title)
      )
  );
  return matches.length === 1 ? matches[0] : null;
}
