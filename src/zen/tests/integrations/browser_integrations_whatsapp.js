/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const PAGE_URL =
  "https://example.com/browser/zen/tests/integrations/whatsapp_page.html";

const NOW = Math.floor(Date.now() / 1000);

/** The actor as ZenActorsManager registers it, but for the sites. */
function registerActor(matches) {
  ChromeUtils.registerWindowActor("ZenWhatsApp", {
    child: { esModuleURI: "resource:///actors/ZenWhatsAppChild.sys.mjs" },
    matches,
    messageManagerGroups: ["browsers"],
    safeForUntrustedWebProcess: true,
  });
}

/** The last message on a row, whose title has the whole text on its own. */
function lastMessage(text, { before = "", shown = text } = {}) {
  return (
    `<span title="\u202a${text}\u202c" data-testid="last-msg-status">` +
    `${before}<span dir="ltr">${shown}</span></span>`
  );
}

function chatRow(id, unreadCount, minutesAgo, extra = {}) {
  return { id, unreadCount, t: NOW - minutesAgo * 60, ...extra };
}

/** Opens the stand-in page in a pinned tab that counts as WhatsApp. */
async function openStandIn({ tables, rows } = {}) {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE_URL);
  gBrowser.pinTab(tab);
  registerCleanupFunction(() => {
    if (!tab.closing && tab.isConnected) {
      BrowserTestUtils.removeTab(tab);
    }
  });
  await showInPage(tab, { tables, rows });
  const integration = ZenIntegrationsManager.integrationFor(tab);
  registerCleanupFunction(() => forgetContext(integration.contextKey));
  return { tab, integration };
}

function showInPage(tab, { tables = null, rows = null }) {
  return SpecialPowers.spawn(
    tab.linkedBrowser,
    [tables, rows],
    async (storedTables, shownRows) => {
      const page = content.wrappedJSObject;
      if (storedTables) {
        await page.storeChats(Cu.cloneInto(storedTables, content));
      }
      if (shownRows) {
        page.showChats(Cu.cloneInto(shownRows, content));
      }
    }
  );
}

function openedIn(tab) {
  return SpecialPowers.spawn(tab.linkedBrowser, [], () =>
    Array.from(content.wrappedJSObject.opened)
  );
}

function scrollTopOf(tab, scrollTo = null) {
  return SpecialPowers.spawn(tab.linkedBrowser, [scrollTo], async top => {
    const pane = content.document.getElementById("pane-side");
    if (top !== null) {
      pane.scrollTop = top;
    }
    return pane.scrollTop;
  });
}

async function readChats(integration) {
  await ZenIntegrationsManager.refresh(integration, { force: true });
  return ZenIntegrationsManager.status(integration.contextKey);
}

add_setup(async function () {
  await ZenIntegrationsManager.init();
  // No page can be served from WhatsApp's own address here, so the test site
  // passes for it as well.
  const matches = sinon.stub(nsZenWhatsAppIntegration, "matches");
  matches.callsFake(
    uri => uri.host === "example.com" || matches.wrappedMethod(uri)
  );
  ChromeUtils.unregisterWindowActor("ZenWhatsApp");
  registerActor(["https://example.com/*"]);
  registerCleanupFunction(() => {
    matches.restore();
    ChromeUtils.unregisterWindowActor("ZenWhatsApp");
    registerActor(["https://web.whatsapp.com/*"]);
  });
});

add_task(async function test_matching_and_lazy_tab() {
  const tab = addWhatsAppTab();
  const integration = ZenIntegrationsManager.integrationFor(tab);
  registerCleanupFunction(() => forgetContext(integration.contextKey));
  Assert.equal(integration.contextKey, "whatsapp:0:web.whatsapp.com");
  Assert.equal(integration.kind, "chats");
  Assert.equal(integration.displayName, "WhatsApp");
  Assert.equal(integration.homeUrl, "https://web.whatsapp.com/");
  Assert.equal(integration.composeUrl, null, "No new chat button");

  const { error } = await readChats(integration);
  Assert.equal(error, "sign-in", "A tab that is not loaded has no chats");
  Assert.ok(!tab.linkedPanel, "And looking for them does not load it");
  BrowserTestUtils.removeTab(tab);

  const other = addIntegrationTab("https://www.whatsapp.com/");
  Assert.equal(ZenIntegrationsManager.integrationFor(other), null);
  BrowserTestUtils.removeTab(other);
});

add_task(function test_unread_rule() {
  const person = chatRow("15550000001@c.us", 2, 5);
  const group = chatRow("1203@g.us", 2, 5);
  Assert.ok(isUnreadChat(person));
  for (const [chat, message] of [
    [{ ...person, unreadCount: 0 }, "Read"],
    [{ ...person, unreadCount: -1 }, "Marked as unread, with nothing to show"],
    [{ ...person, archive: true }, "Archived"],
    [{ ...person, isLocked: true }, "Behind the chat lock"],
    [{ ...person, muteExpiration: -1 }, "Muted for good"],
    [{ ...person, muteExpiration: NOW + 600 }, "Muted for now"],
    [{ ...group, muteExpiration: -1 }, "A muted group"],
    [chatRow("1203@newsletter", 2, 5), "A channel"],
    [chatRow("status@broadcast", 2, 5), "Status updates"],
  ]) {
    Assert.ok(!isUnreadChat(chat), message);
  }
  Assert.ok(
    isUnreadChat({ ...person, muteExpiration: NOW - 600 }),
    "No longer muted"
  );
  Assert.ok(
    isUnreadChat({ ...group, muteExpiration: -1, unreadMentionsOfMe: ["id"] }),
    "A muted group that mentions the user"
  );
});

add_task(function test_names() {
  const group = chatRow("1203@g.us", 1, 0, { name: "Old subject" });
  Assert.equal(chatNames(group, { group: { subject: "Hike" } })[0], "Hike");
  Assert.equal(chatNames(group)[0], "Old subject");

  const person = chatRow("77@lid", 1, 0);
  const byId = { id: "77@lid", phoneNumber: "12125550147@c.us" };
  const byNumber = { id: "12125550147@c.us", pushname: "Dana" };
  Assert.deepEqual(
    chatNames(person, { contacts: [byId, byNumber] }),
    ["+12125550147", "~Dana"],
    "A stranger goes by number; the name they picked is marked as such"
  );
  Assert.equal(
    chatNames(person, { contacts: [byId, { ...byNumber, name: "Dana L" }] })[0],
    "Dana L",
    "A saved name comes first, whichever row has it"
  );
  for (const [verifiedLevel, name] of [
    [1, "+12125550147"],
    [2, "Zen"],
  ]) {
    Assert.equal(
      chatNames(person, {
        contacts: [{ ...byId, verifiedName: "Zen", verifiedLevel }],
      })[0],
      name,
      "A business goes by name once WhatsApp verified it"
    );
  }
});

add_task(function test_row_matching() {
  const dana = { title: "Dana", unread: 2 };
  const number = { title: "+1 (212) 555-0147", unread: 1 };
  const rows = [dana, number, { title: "Omer", unread: 999 }];
  Assert.equal(rowOfChat(rows, { names: ["Dana"], unread: 2 }), dana);
  Assert.equal(
    rowOfChat(rows, { names: ["+12125550147"], unread: 1 }),
    number,
    "However a phone number is spaced"
  );
  Assert.ok(rowOfChat(rows, { names: ["Omer"], unread: 1200 }), "999+");
  Assert.equal(rowOfChat(rows, { names: ["Dana"], unread: 3 }), null);
  Assert.equal(
    rowOfChat([dana, { ...dana }], { names: ["Dana"], unread: 2 }),
    null,
    "Two rows that both fit could be either"
  );
  Assert.ok(
    rowOfChat([{ title: "Dana", unread: NaN }], { names: ["Dana"], unread: 2 }),
    "A count in other digits does not rule a row out"
  );
});

add_task(async function test_reads_the_page() {
  const { tab, integration } = await openStandIn();
  let status = await readChats(integration);
  Assert.equal(status.error, "sign-in", "Until the page shows its chats");

  await showInPage(tab, { rows: [] });
  status = await readChats(integration);
  Assert.equal(status.error, "failed", "Without a database there is no answer");
  Assert.deepEqual(
    await SpecialPowers.spawn(tab.linkedBrowser, [], () =>
      content.indexedDB.databases()
    ),
    [],
    "And looking for one leaves none behind"
  );

  await showInPage(tab, {
    tables: {
      chat: [
        chatRow("12125550147@c.us", 1, 30),
        chatRow("77@lid", 2, 10),
        chatRow("1203@g.us", 1200, 20),
        chatRow("15550000002@c.us", 3, 40),
        chatRow("15550000003@c.us", 1, 50),
        chatRow("15550000004@c.us", 4, 60),
        chatRow("15550000005@c.us", 0, 1),
        chatRow("1204@g.us", 5, 1),
      ],
      contact: [
        { id: "77@lid", phoneNumber: "15550000001@c.us" },
        { id: "15550000001@c.us", name: "דנה" },
        { id: "15550000002@c.us", name: "Tom" },
        { id: "15550000003@c.us", name: "Maya" },
        { id: "15550000004@c.us", name: "Out of view" },
      ],
      "group-metadata": [
        { id: "1203@g.us", subject: "Weekend hike" },
        { id: "1204@g.us", subject: "Community", isParentGroup: true },
      ],
    },
    rows: [
      { title: "דנה", count: "2", status: lastMessage("מתי את מגיעה?") },
      {
        title: "Weekend hike",
        count: "999+",
        status: lastMessage("I can drive 🚗", {
          before: "<div><span>Omer</span></div><span>:&nbsp;</span>",
          shown: 'I can drive <img alt="🚗">',
        }),
      },
      {
        title: "+1 (212) 555-0147",
        count: "1",
        status: lastMessage("Your parcel is here"),
      },
      {
        title: "Tom",
        count: "3",
        status: lastMessage("0:14", {
          before:
            '<div data-testid="chat-msg-symbol"><svg><title>ic-keyboard-voice-filled</title></svg></div>',
        }),
      },
      {
        title: "Maya",
        count: "1",
        status: lastMessage("See you there", {
          before: '<span>Maya reacted <img alt="❤️"> to:</span>"',
          shown: 'See you there"',
        }),
      },
    ],
  });
  status = await readChats(integration);
  Assert.equal(status.error, null);
  Assert.deepEqual(
    status.items.map(({ title, author, text, unread }) => [
      title,
      author,
      text,
      unread,
    ]),
    [
      ["דנה", "", "מתי את מגיעה?", 2],
      ["Weekend hike", "Omer:", "I can drive 🚗", 1200],
      ["+1 (212) 555-0147", "", "Your parcel is here", 1],
      ["Tom", "", "🎤 0:14", 3],
      ["Maya", "Maya reacted ❤️ to:", "See you there", 1],
      ["Out of view", "", "", 4],
    ],
    "The unread chats, latest first, with what their rows say"
  );
  Assert.equal(status.items[0].time, (NOW - 600) * 1000);

  Assert.ok(
    !Object.keys(ZenIntegrationsManager.storedState.contexts).some(key =>
      key.startsWith("whatsapp:")
    ),
    "None of it goes to the profile"
  );
  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_opens_a_chat() {
  const names = Array.from({ length: 60 }, (_, index) => `Chat ${index}`);
  const { tab, integration } = await openStandIn({
    tables: {
      chat: names.map((_, index) => chatRow(`${index}@c.us`, index % 2, index)),
      contact: names.map((name, index) => ({ id: `${index}@c.us`, name })),
    },
    rows: names.map((title, index) => ({
      title,
      count: index % 2 ? "1" : "",
      opensOn: index === 3 ? "mousedown" : "click",
    })),
  });
  const { items } = await readChats(integration);
  const itemOf = title => items.find(item => item.title === title);
  const loadStub = sinon.stub(integration, "loadInTab");
  registerCleanupFunction(() => loadStub.restore());
  const other = await BrowserTestUtils.openNewForegroundTab(gBrowser);

  integration.open(itemOf("Chat 1"), tab);
  await TestUtils.waitForTick();
  Assert.deepEqual(await openedIn(tab), [], "Nothing opens out of sight");
  await BrowserTestUtils.switchTab(gBrowser, tab);
  await TestUtils.waitForCondition(
    async () => (await openedIn(tab)).length === 1,
    "The chat opens once its tab shows"
  );

  await BrowserTestUtils.switchTab(gBrowser, other);
  await ZenIntegrationsManager.openItem(integration, itemOf("Chat 3"), tab);
  Assert.equal(gBrowser.selectedTab, tab, "An item selects its tab");
  await TestUtils.waitForCondition(
    async () => (await openedIn(tab)).length === 2,
    "Rows that open as the button goes down work too"
  );

  await ZenIntegrationsManager.openItem(integration, itemOf("Chat 41"), tab);
  await TestUtils.waitForCondition(
    async () => (await openedIn(tab)).length === 3,
    "A chat further down is scrolled to"
  );
  Assert.deepEqual(await openedIn(tab), ["Chat 1", "Chat 3", "Chat 41"]);

  await scrollTopOf(tab, 500);
  integration.open({ id: "0@c.us", names: ["Not on the list"] }, tab);
  await TestUtils.waitForCondition(
    async () => (await scrollTopOf(tab)) !== 500,
    "A chat that is not listed is looked for"
  );
  await TestUtils.waitForCondition(
    async () => (await scrollTopOf(tab)) === 500,
    "And the list goes back to where it was"
  );
  Assert.equal((await openedIn(tab)).length, 3, "Without opening another");

  integration.open({ url: integration.homeUrl }, tab);
  Assert.ok(!loadStub.called, "A page that is running is never loaded again");
  BrowserTestUtils.removeTab(other);
  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_opens_a_tab_that_left() {
  const tab = addWhatsAppTab();
  const integration = ZenIntegrationsManager.integrationFor(tab);
  registerCleanupFunction(() => forgetContext(integration.contextKey));
  const loadStub = sinon.stub(integration, "loadInTab");
  integration.open({ id: "1@c.us", names: ["Dana"] }, tab);
  Assert.deepEqual(
    loadStub.firstCall.args,
    [tab, "https://web.whatsapp.com/"],
    "Without WhatsApp in the tab it is loaded there"
  );
  loadStub.restore();
  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_turning_off_forgets_the_chats() {
  const tab = addWhatsAppTab();
  const integration = ZenIntegrationsManager.integrationFor(tab);
  const { contextKey } = integration;
  registerCleanupFunction(() => forgetContext(contextKey));
  const fetchStub = sinon.stub(integration, "fetchItems");
  fetchStub.resolves([{ id: "1@c.us", names: ["Dana"], title: "Dana" }]);
  await optInPrefs({ type: "whatsapp" });
  Assert.equal((await readChats(integration)).items.length, 1);
  ZenIntegrationsManager.optOut("whatsapp");
  Assert.deepEqual(
    ZenIntegrationsManager.status(contextKey).items,
    [],
    "What was read goes when previews are turned off"
  );
  await SpecialPowers.popPrefEnv();
  fetchStub.restore();
  BrowserTestUtils.removeTab(tab);
});
