import {escapeHtml as h} from '/shared/engine.js';

// Indeterminate feedback only: completion always follows the real request.
export function loadingView({title='One bit at a time.',message='Opening your learning space.',compact=false}={}){
 return `<div class="quest-loading ${compact?'quest-loading-compact':''}" role="status" aria-live="polite" aria-busy="true"><div class="quest-loading-buddy" aria-hidden="true"><img src="/assets/byte-loading.svg" width="112" height="118" alt=""><span class="quest-loading-shadow"></span></div><div class="quest-loading-copy"><h2>${h(title)}</h2><p>${h(message)}</p><span class="quest-loading-dots" aria-hidden="true"><i></i><i></i><i></i></span></div></div>`;
}
