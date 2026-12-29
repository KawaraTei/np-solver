// Game navigation is separate from the choice of a Hold'em solution.
function gameSwitch(current) {
  const choices = [
    ["holdem", "テキサスホールデム", "ノーリミット · 6人卓", "./"],
    ["draw", "2-7 トリプルドロー", "固定リミット · ヘッズアップ", "./27td.html"],
  ];
  const title = document.querySelector("#gameName");
  const picker = document.createElement("button");
  picker.className = "gamePick";
  picker.textContent = title.textContent;
  picker.setAttribute("aria-label", title.textContent + "、ゲームを切り替え");
  const menu = document.createElement("nav");
  menu.id = "gameChoices";
  menu.popover = "auto";
  menu.setAttribute("aria-label", "ゲームを切り替え");
  const heading = document.createElement("span");
  heading.textContent = "ゲームを切り替え";
  menu.append(heading);
  const key = "np-holdem-position";
  for (const [id, name, format, path] of choices) {
    const active = current === id;
    const entry = document.createElement(active ? "div" : "a");
    entry.className = "gameOption";
    if (active) entry.setAttribute("aria-current", "page");
    else {
      entry.href = path;
      // Save only the Hold'em viewer fragment on an explicit game change.
      // A direct visit or disabled session storage still has a valid link.
      if (id === "draw") entry.addEventListener("click", () => {
        try { sessionStorage.setItem(key, location.hash); } catch {}
      });
      else {
        try {
          const hash = sessionStorage.getItem(key);
          if (hash?.startsWith("#")) entry.hash = hash;
        } catch {}
      }
    }
    const label = document.createElement("strong");
    label.textContent = name;
    const details = document.createElement("small");
    details.textContent = format;
    entry.append(label, details);
    menu.append(entry);
  }
  title.replaceChildren(picker);
  document.querySelector("header").after(menu);
  picker.popoverTargetElement = menu;
  menu.addEventListener("beforetoggle", e => {
    if (e.newState !== "open") return;
    const rect = picker.getBoundingClientRect();
    menu.style.top = rect.bottom + 4 + "px";
    menu.style.left = Math.max(8, rect.left - 6) + "px";
  });
  window.addEventListener("pagehide", () => menu.hidePopover());
}

gameSwitch(document.querySelector("script[data-game]").dataset.game);
