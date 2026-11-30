// SPDX-License-Identifier: MIT
// Copy buttons and pack search. No tracking, no storage, no network beyond this site's own index.

const announce = (text) => {
  const el = document.getElementById("announcer");
  if (el) el.textContent = text;
};

const copyText = async (text) => {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.className = "sr-only";
  document.body.appendChild(area);
  area.select();
  document.execCommand("copy");
  area.remove();
};

const setupCopy = () => {
  for (const button of document.querySelectorAll("button[data-copy]")) {
    button.hidden = false;
    button.addEventListener("click", async () => {
      const source = document.getElementById(button.dataset.copy);
      if (!source) return;
      try {
        await copyText(source.textContent);
        button.textContent = "Copied";
        button.dataset.done = "";
        announce("Copied to the clipboard");
      } catch {
        button.textContent = "Press Ctrl+C";
        const range = document.createRange();
        range.selectNodeContents(source);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
      setTimeout(() => {
        button.textContent = "Copy";
        delete button.dataset.done;
      }, 1800);
    });
  }
};

const setupSearch = async () => {
  const form = document.querySelector("form[data-filters]");
  const list = document.getElementById("cards");
  if (!form || !list) return;
  form.hidden = false;
  const cards = [...list.querySelectorAll("li[data-id]")];
  const terms = new Map(cards.map((c) => [c.dataset.id, c.textContent.toLowerCase()]));
  try {
    const res = await fetch("search-index.json");
    if (res.ok) for (const e of await res.json()) terms.set(e.id, e.terms);
  } catch {
    // Without the index, search falls back to the text on each card.
  }
  const q = form.querySelector("#q");
  const risky = form.querySelector("#risky");
  const count = document.getElementById("count");
  const empty = document.getElementById("empty");
  const params = new URLSearchParams(window.location.search);
  if (params.get("q")) q.value = params.get("q");

  const apply = () => {
    const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
    const status = form.querySelector('input[name="status"]:checked')?.value ?? "all";
    let shown = 0;
    for (const card of cards) {
      const hay = terms.get(card.dataset.id) ?? "";
      const ok =
        words.every((w) => hay.includes(w)) &&
        (status === "all" || card.dataset.status === status) &&
        (!risky.checked || card.dataset.risky === "true");
      card.hidden = !ok;
      if (ok) shown++;
    }
    count.textContent = `${shown} of ${cards.length} packs`;
    empty.hidden = shown > 0;
  };
  form.addEventListener("input", apply);
  form.addEventListener("submit", (e) => e.preventDefault());
  apply();
};

setupCopy();
setupSearch();
