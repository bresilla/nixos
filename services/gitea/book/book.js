document.addEventListener('DOMContentLoaded', () => {
  const filter = document.querySelector('.repo-book-filter');
  if (!filter) return;

  const nav = document.getElementById(filter.getAttribute('aria-controls'));
  const rows = [...nav.querySelectorAll('[data-book-title]')];
  const originalOpen = new Map([...nav.querySelectorAll('details')].map((item) => [item, item.open]));
  const empty = nav.querySelector('.repo-book-empty');

  filter.hidden = false;
  filter.addEventListener('input', () => {
    const query = filter.value.trim().toLocaleLowerCase();
    const visible = new Set();
    for (const row of rows) {
      if (!query || !row.dataset.bookTitle.toLocaleLowerCase().includes(query)) continue;
      for (let item = row.closest('li'); item; item = item.parentElement.closest('li')) {
        visible.add(item);
      }
    }
    for (const row of rows) row.closest('li').hidden = Boolean(query) && !visible.has(row.closest('li'));
    for (const item of nav.querySelectorAll('.repo-book-divider')) item.hidden = Boolean(query);
    for (const [item, wasOpen] of originalOpen) item.open = query ? visible.has(item.closest('li')) : wasOpen;
    empty.hidden = !query || visible.size > 0;
  });
});
