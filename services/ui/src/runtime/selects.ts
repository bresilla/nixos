/* Replaces single-choice <select> elements with keyboard-accessible custom menus. */
export function selects(root: ParentNode = document): void {
  const chevron =
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M4.4 6.2 8 9.8l3.6-3.6"/></svg>';
  let open: HTMLElement | null = null;

  const close = (focus: boolean) => {
    if (!open) return;
    const pick = open;
    open = null;
    pick.classList.remove("open");
    const menu = pick.querySelector<HTMLElement>(".pick-menu");
    const button = pick.querySelector<HTMLButtonElement>(".pick-button");
    if (menu) menu.hidden = true;
    if (button) {
      button.setAttribute("aria-expanded", "false");
      if (focus) button.focus();
    }
  };

  document.addEventListener("click", (event) => {
    if (open && !open.contains(event.target as Node | null)) close(false);
  });

  for (const select of root.querySelectorAll<HTMLSelectElement>("select:not([multiple]):not([data-native])")) {
    if (select.closest(".pick")) continue;
    const pick = document.createElement("div");
    pick.className = "pick " + select.className;

    const button = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "pick-button",
    });
    button.setAttribute("aria-haspopup", "listbox");
    button.setAttribute("aria-expanded", "false");

    const label = document.createElement("span");
    button.append(label);
    button.insertAdjacentHTML("beforeend", chevron);

    const menu = Object.assign(document.createElement("div"), {
      className: "pick-menu",
      hidden: true,
    });
    menu.setAttribute("role", "listbox");

    const show = () => {
      label.textContent = select.selectedOptions[0]?.textContent ?? "";
      items.forEach((item, i) => item.setAttribute("aria-selected", String(i === select.selectedIndex)));
    };

    const choose = (option: HTMLOptionElement) => {
      if (option.disabled) return;
      select.value = option.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      show();
      close(true);
    };

    const items = Array.from(select.options).map((option) => {
      const item = Object.assign(document.createElement("div"), {
        className: "pick-item",
        tabIndex: -1,
        textContent: option.textContent,
      });
      item.setAttribute("role", "option");
      if (option.disabled) item.setAttribute("aria-disabled", "true");
      item.addEventListener("click", () => choose(option));
      menu.append(item);
      return item;
    });

    const usable = () => items.filter((item) => item.getAttribute("aria-disabled") !== "true");

    const reveal = () => {
      if (open && open !== pick) close(false);
      open = pick;
      pick.classList.add("open");
      menu.hidden = false;
      button.setAttribute("aria-expanded", "true");
      (items[select.selectedIndex] || usable()[0])?.focus();
    };

    button.addEventListener("click", () => (open === pick ? close(true) : reveal()));
    button.addEventListener("keydown", (event) => {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
        event.preventDefault();
        reveal();
      }
    });

    menu.addEventListener("keydown", (event) => {
      const list = usable();
      const at = list.indexOf(document.activeElement as HTMLDivElement);
      if (event.key === "ArrowDown") list[Math.min(at + 1, list.length - 1)]?.focus();
      else if (event.key === "ArrowUp") list[Math.max(at - 1, 0)]?.focus();
      else if (event.key === "Home") list[0]?.focus();
      else if (event.key === "End") list[list.length - 1]?.focus();
      else if (event.key === "Enter" || event.key === " ") {
        const option = select.options[items.indexOf(document.activeElement as HTMLDivElement)];
        if (option) choose(option);
      } else if (event.key === "Escape") close(true);
      else if (event.key === "Tab") {
        close(false);
        return;
      } else return;
      event.preventDefault();
    });

    select.addEventListener("change", show);
    select.before(pick);
    pick.append(button, menu, select);
    select.hidden = true;
    select.tabIndex = -1;
    show();
  }
}
