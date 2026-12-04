const $ = id => document.getElementById(id);
const preview = new URL(location.href).searchParams.get('preview') === '1';
const data = preview ? (await import('./fixtures.mjs')).issues : null;
if (preview) $('preview-note').hidden = false;
else $('home-link').href = 'https://blancheplanet.github.io/blan--Laurie--house/?room=living';
const archive = $('archive'), article = $('article'), status = $('status');
let issues = [], category = '', request = 0;

function e(tag, text, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function dateTag(date) {
  const d = e('time', date); d.dateTime = date; return d;
}
async function get(path) {
  const res = await fetch('/api/' + path, {credentials:'same-origin', cache:'no-store', headers:{Accept:'application/json'}});
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}
function renderFilters() {
  const names = [...new Set(issues.map(x => x.category))].sort((a,b) => a.localeCompare(b,'zh'));
  if (category && !names.includes(category)) category = '';
  $('filters').replaceChildren(...['',...names].map(name => {
    const button = e('button', name || '全部');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(name === category));
    button.addEventListener('click', () => {
      category = name;
      for(const other of $('filters').children) other.setAttribute('aria-pressed', String(button === other));
      renderIssues();
    });
    return button;
  }));
}
function renderIssues() {
  const entries = issues.filter(x => !category || x.category === category);
  $('issues').replaceChildren(...entries.map(entry => {
    const card = e('li',undefined,'issue'), title = e('a',entry.title,'issue-title');
    title.href = '#read/' + entry.slug;
    const meta = e('p',undefined,'issue-meta');
    meta.append(dateTag(entry.date),' · ',entry.category);
    card.append(e('p',entry.issue,'folio'),title,meta);
    return card;
  }));
  status.textContent = entries.length ? `${entries.length} 篇文章` : '暂时没有可阅读的文章。';
}
function renderBody(blocks) {
  const output = [];
  let list = null;
  for (const block of blocks) {
    if (block.kind === 'bullet' || block.kind === 'number') {
      const tag = block.kind === 'bullet' ? 'ul' : 'ol';
      if (list?.localName !== tag) {list = e(tag); output.push(list);}
      list.append(e('li',block.text)); continue;
    }
    list = null;
    const tag = {paragraph:'p', heading:'h3', subheading:'h4', quote:'blockquote', divider:'hr'}[block.kind];
    if (tag) output.push(e(tag,block.text));
  }
  $('article-body').replaceChildren(...output);
}
async function route({focus=false, reload=false}={}) {
  const seq = ++request, slug = location.hash.match(/^#read\/([a-z0-9-]{1,72})$/)?.[1];
  if (slug) {
    archive.hidden = true; article.hidden = false;
    for (const id of ['article-issue','article-meta','article-body']) $(id).replaceChildren();
    $('article-title').textContent = '正在翻页…';
    window.scrollTo(0,0);
    try {
      const x = preview ? data.find(y=>y.slug===slug) : await get('articles/' + slug);
      if(seq !== request) return;
      if(!x) throw new Error('404');
      $('article-issue').textContent = x.issue;
      $('article-title').textContent = x.title;
      $('article-meta').append(dateTag(x.date),' · ',x.category);
      renderBody(x.body);
    } catch(err) {
      if(seq !== request) return;
      $('article-title').textContent = err.message === '404' ? '这篇文章目前不可读' : '暂时打不开文章，请稍后重试';
    }
    if(focus) $('article-title').focus({preventScroll:true});
    return;
  }
  article.hidden = true; archive.hidden = false;
  if(focus) $('archive-title').focus();
  if(reload || !issues.length) {
    $('refresh').disabled=true;
    $('issues').replaceChildren(); $('filters').replaceChildren();
    status.textContent = '正在读取目录…';
    try {
      const entries = preview ? [...data].reverse() : (await get('articles')).items;
      if(seq !== request) return;
      issues=entries;
    } catch {
      if(seq !== request) return;
      issues=[];
      status.textContent = '暂时无法读取杂志目录，请稍后刷新。';
      return;
    } finally { $('refresh').disabled=false; }
  }
  renderFilters(); renderIssues();
}
$('refresh').hidden = preview;
$('refresh').addEventListener('click', () => route({reload:true}));
window.addEventListener('hashchange', () => route({focus:true}));
await route();
