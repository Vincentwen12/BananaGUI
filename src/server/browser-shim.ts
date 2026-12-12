/** 浏览器代理页的导航桥：把链接/GET 表单改写成 /api/browser，并通知父窗口更新地址栏。 */
const SHIM = `<meta name="referrer" content="no-referrer"><base href="__BASE__"><script>(function(){const b=document.querySelector('base');const base=b?b.href:location.href;function p(u){try{const a=new URL(u,base);if(a.protocol!=='http:'&&a.protocol!=='https:')return u;return '/api/browser?url='+encodeURIComponent(a.href)}catch{return u}}function go(u){try{parent.postMessage({type:'banana-browser-nav',url:new URL(u,base).href},'*')}catch(e){}location.href=p(u)}document.addEventListener('click',function(e){const a=e.target&&e.target.closest?e.target.closest('a'):null;if(!a)return;const h=a.getAttribute('href');if(!h||h.startsWith('#')||h.startsWith('javascript:')||h.startsWith('mailto:'))return;e.preventDefault();go(a.href)},true);document.addEventListener('submit',function(e){const f=e.target;if(!f||!f.tagName||f.tagName!=='FORM')return;const m=(f.getAttribute('method')||'get').toLowerCase();if(m!=='get')return;e.preventDefault();const u=new URL(f.getAttribute('action')||base,base);try{new FormData(f).forEach(function(v,k){if(typeof v==='string')u.searchParams.set(k,v)})}catch(err){}go(u.href)},true)})();</script>`;

export function injectBrowserShim(html: string, base: string): string {
  const safe = base.replace(/"/g, '&quot;');
  const inject = SHIM.replace('__BASE__', safe);
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (tag) => `${tag}${inject}`) : `${inject}${html}`;
}
