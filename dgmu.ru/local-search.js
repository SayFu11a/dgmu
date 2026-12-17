(() => {
  const currentScript = document.currentScript;
  if (!currentScript) return;

  const siteRoot = new URL('.', currentScript.src);
  const searchAnchor = document.querySelector('a[aria-label="Поиск"]');
  const searchPage = searchAnchor
    ? new URL(searchAnchor.getAttribute('href'), window.location.href)
    : new URL('index1919.html', siteRoot);
  searchPage.search = '';
  searchPage.hash = '';

  // Keep forms local even if a page's original WordPress markup points at dgmu.ru.
  document.querySelectorAll('form[role="search"]').forEach((form) => {
    form.action = searchPage.pathname;
    form.method = 'get';
    form.addEventListener('submit', (event) => {
      const input = form.querySelector('input[name="s"]');
      if (!input || !input.value.trim()) {
        event.preventDefault();
        input?.focus();
      }
    });
  });

  const resultsSection = document.querySelector('.site-search-results');
  if (!resultsSection) return;

  const form = resultsSection.querySelector('form[role="search"]');
  const input = form?.querySelector('input[name="s"]');
  const summary = resultsSection.querySelector('.site-search-results__summary');
  if (!form || !input || !summary) return;

  const output = document.createElement('div');
  output.className = 'local-search-results';
  output.setAttribute('aria-live', 'polite');
  summary.insertAdjacentElement('afterend', output);

  const style = document.createElement('style');
  style.textContent = `
    .local-search-results { display: grid; gap: 1rem; margin-top: 1.25rem; }
    .local-search-result { padding: 1rem 0; border-bottom: 1px solid #dbe3eb; }
    .local-search-result a { color: #123f71; font-weight: 700; text-decoration: none; }
    .local-search-result a:hover { text-decoration: underline; }
    .local-search-result p { margin: .45rem 0 0; line-height: 1.6; color: #4b5563; }
    .local-search-result mark { background: #fff0a8; padding: 0 .08em; }
    .local-search-more { justify-self: start; margin-top: .5rem; }
  `;
  document.head.append(style);

  function appendSafeExcerpt(parent, excerpt) {
    const parsed = new DOMParser().parseFromString(excerpt || '', 'text/html');
    const copy = (source, destination) => {
      for (const node of source.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) {
          destination.append(document.createTextNode(node.nodeValue));
        } else if (node.nodeType === Node.ELEMENT_NODE) {
          if (node.tagName.toLowerCase() === 'mark') {
            const mark = document.createElement('mark');
            copy(node, mark);
            destination.append(mark);
          } else {
            copy(node, destination);
          }
        }
      }
    };
    copy(parsed.body, parent);
  }

  const query = new URLSearchParams(window.location.search).get('s')?.trim() || '';
  input.value = query;
  if (!query) {
    summary.textContent = 'Введите название материала или ключевые слова. Поиск работает по сохранённым страницам сайта.';
    input.focus({ preventScroll: true });
    return;
  }

  summary.textContent = 'Ищем по сохранённым страницам…';
  const pagefindUrl = new URL('_pagefind/pagefind.js', siteRoot);
  import(pagefindUrl.href)
    .then(async (pagefind) => {
      const response = await pagefind.search(query);
      const items = await Promise.all(response.results.map((result) => result.data()));
      const batchSize = 20;
      let shown = 0;

      function renderNextBatch() {
        const batch = items.slice(shown, shown + batchSize);
        for (const item of batch) {
          const article = document.createElement('article');
          article.className = 'local-search-result';
          const link = document.createElement('a');
          link.href = new URL(item.url, siteRoot).href;
          link.textContent = item.meta?.title || item.url;
          const excerpt = document.createElement('p');
          appendSafeExcerpt(excerpt, item.excerpt);
          article.append(link, excerpt);
          output.append(article);
        }
        shown += batch.length;
        const more = output.querySelector('.local-search-more');
        more?.remove();
        if (shown < items.length) {
          const button = document.createElement('button');
          button.className = 'btn btn-blue local-search-more';
          button.type = 'button';
          button.textContent = 'Показать ещё';
          button.addEventListener('click', renderNextBatch);
          output.append(button);
        }
      }

      if (!items.length) {
        summary.textContent = `По запросу «${query}» ничего не найдено в сохранённых страницах.`;
        return;
      }
      summary.textContent = `Найдено материалов: ${items.length}.`;
      renderNextBatch();
    })
    .catch((error) => {
      console.error('Local search failed:', error);
      summary.textContent = 'Не удалось загрузить поисковый индекс. Проверьте, что сайт открыт через веб-сервер и папка _pagefind опубликована.';
    });
})();
