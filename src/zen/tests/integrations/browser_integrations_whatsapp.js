/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { nsZenWhatsAppIntegration } = ChromeUtils.importESModule(
  "resource:///modules/zen/integrations/WhatsAppIntegration.sys.mjs"
);

/** Puts the actor on a site, the way ZenActorsManager does for WhatsApp. */
function registerActor(site) {
  ChromeUtils.registerWindowActor("ZenWhatsApp", {
    child: { esModuleURI: "resource:///actors/ZenWhatsAppChild.sys.mjs" },
    matches: [`${site}/*`],
    safeForUntrustedWebProcess: true,
  });
}

/** A row of the chat list, with the parts of WhatsApp's that are read. */
function chatRow({ name, text, unread }, index) {
  const count =
    unread === undefined
      ? ""
      : `<span data-testid="icon-unread-count">${unread}</span>`;
  return `
    <div role="row"><div data-chatlist-index="${index}">
      <span title="${name}">${name}</span>
      <span data-testid="chat-list-timestamp">12:30 PM</span>
      <div data-testid="cell-frame-secondary">
        <div>${text}</div><div>${count}</div>
      </div>
    </div></div>`;
}

/**
 * Opens a pinned tab with a chat list that only draws the rows around where it
 * is scrolled to, like WhatsApp's. A search was left open in it, and the page's
 * title says which row was clicked.
 */
async function openChatList(chats, userContextId = 0) {
  const html = `
    <div id="side">
      <input value="Dana">
      <div id="pane-side" style="height: 100px; overflow: auto">
        <div style="height: 5000px"></div>
      </div>
    </div>
    <script>
      const chats = ${JSON.stringify(chats)};
      let rows = [chats.at(-1)].map(${chatRow});
      const list = document.getElementById("pane-side");
      list.onscroll = () => {
        const first = Math.floor(list.scrollTop / 50);
        list.firstElementChild.innerHTML = rows
          .slice(first, first + 12)
          .join("");
      };
      document.querySelector("input").oninput = () => setTimeout(() => {
        rows = chats.map(${chatRow});
        list.onscroll();
      }, 400);
      list.onclick = ({ target }) => {
        document.title = target.parentNode.dataset.chatlistIndex;
      };
    </script>`;
  const tab = BrowserTestUtils.addTab(
    gBrowser,
    `https://example.com/document-builder.sjs?html=${encodeURIComponent(html)}`,
    { userContextId }
  );
  gBrowser.pinTab(tab);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser);
  const integration = ZenIntegrationsManager.integrationFor(tab);
  registerCleanupFunction(() => forgetContext(integration.contextKey));
  return { tab, integration };
}

add_setup(async function () {
  await ZenIntegrationsManager.init();
  // Nothing can be served from WhatsApp's own address here.
  const matches = sinon.stub(nsZenWhatsAppIntegration, "matches");
  matches.callsFake(uri => uri.host === "example.com");
  ChromeUtils.unregisterWindowActor("ZenWhatsApp");
  registerActor("https://example.com");
  registerCleanupFunction(() => {
    matches.restore();
    ChromeUtils.unregisterWindowActor("ZenWhatsApp");
    registerActor("https://web.whatsapp.com");
  });
});

add_task(async function test_latest_chats() {
  const chats = Array.from({ length: 60 }, (_, index) => ({
    name: `Chat ${index}`,
    text: "Hello",
  }));
  chats[0] = { name: "Dana", text: 'Tea? <img alt="&#x2615;">', unread: "2" };
  chats[1].text =
    "Omer: <svg><title>ic-keyboard-voice-filled</title></svg>0:14";
  chats[2].text = "<svg><title>wds-ic-read</title></svg>See you";
  chats[3].text = "";
  chats[5] = { name: "Chat 4", text: "Another one" };
  chats[10].unread = "";
  const { tab, integration } = await openChatList(chats);
  const { contextKey } = integration;
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.document.getElementById("pane-side").scrollTop = 2000;
  });

  await ZenIntegrationsManager.refresh(integration, { force: true });
  const { items, error } = ZenIntegrationsManager.status(contextKey);
  Assert.equal(error, null);
  const item = (sender, title = "Hello", unread = null) => ({
    sender,
    title,
    age: "12:30 PM",
    unread,
  });
  Assert.deepEqual(
    [...items],
    [
      item("Dana", "Tea? ☕", "2"),
      item("Chat 1", "Omer: 🎤 0:14"),
      item("Chat 2", "✓ See you"),
      item("Chat 3", " "),
      item("Chat 4"),
      item("Chat 4", "Another one"),
      item("Chat 6"),
      item("Chat 7"),
      item("Chat 10", "Hello", "•"),
    ],
    "The latest chats are read off the top of the list, then the unread ones"
  );
  Assert.deepEqual(
    JSON.parse(JSON.stringify(ZenIntegrationsManager.storedState)).contexts[
      contextKey
    ].items,
    [],
    "None of it is written to the profile"
  );

  await ZenIntegrationsManager.openItem(integration, items[5], tab);
  Assert.equal(gBrowser.selectedTab, tab, "An item selects its tab");
  await TestUtils.waitForCondition(
    () => tab.linkedBrowser.contentTitle === "5",
    "And opens its chat, also when another one has the same name"
  );
  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_tab_not_loaded() {
  const other = await openChatList([{ name: "Dana" }], 1);
  const tab = addIntegrationTab("https://example.com/");
  const integration = ZenIntegrationsManager.integrationFor(tab);
  for (const [read, error] of [
    [integration, "sign-in"],
    [other.integration, null],
  ]) {
    await ZenIntegrationsManager.refresh(read, { force: true });
    Assert.equal(
      ZenIntegrationsManager.status(read.contextKey).error,
      error,
      "Only the container with a running page has chats"
    );
  }
  Assert.ok(!tab.linkedPanel, "And looking for them does not load the tab");
  BrowserTestUtils.removeTab(tab);
  BrowserTestUtils.removeTab(other.tab);
});
