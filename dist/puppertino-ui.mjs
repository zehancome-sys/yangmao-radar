import {escapeHtml as e} from './views.mjs';

/** Native radio semantics and the upstream Puppertino v2 segmented markup. */
export function renderPortraitSegments(tabs, selected, disabled=false){
  return `<div class="p-segmented p-segmented-xlarge p-segmented-gray" role="group" aria-label="画像页面">${tabs.map(([id,label])=>`<label class="p-segment portrait-tab ${id===selected?'active':''}"><input type="radio" name="portrait-view" value="${e(id)}" data-portrait-view="${e(id)}" ${id===selected?'checked':''} ${disabled?'disabled':''}><span>${e(label)}</span></label>`).join('')}</div>`;
}

/**
 * Bridge existing event hooks to upstream components, including async fragments.
 * Input nodes are moved, never cloned: values, labels, names, validation and
 * delegated application events remain attached to the original controls.
 */
export function enhancePuppertino(root){
  const each=(selector,visit)=>{
    if(root.nodeType===1&&root.matches(selector))visit(root);
    root.querySelectorAll?.(selector).forEach(visit);
  };
  each('.btn,.text-link,.icon-btn,.save-btn',button=>{
    button.classList.add('p-button','p-button-large');
    if(button.classList.contains('source-delete'))button.classList.add('p-button-destructive');
    else if(button.classList.contains('btn-primary'))button.classList.add('p-button-primary');
    else if(button.matches('.text-link,.btn-ghost,.icon-btn,.save-btn'))button.classList.add('p-button-borderless');
    if(button.matches('.icon-btn,.save-btn'))button.classList.add('p-button-icon-only');
  });
  each('input.input,textarea.textarea,.search-input>input',input=>{
    input.classList.add('p-field','p-field-xlarge');
  });
  each('select.select',select=>{
    if(select.parentElement.classList.contains('p-select'))return;
    const wrapper=document.createElement('div');
    wrapper.className='p-select app-select';
    select.before(wrapper);wrapper.append(select);
  });
  each('input[type=checkbox]',input=>{
    if(input.closest('.p-checkbox,.p-switch'))return;
    let label=input.parentElement;
    // An input inside a span may already belong to an outer label. Use the
    // span as the paint host instead of creating an invalid nested label.
    if(label.tagName!=='LABEL'&&!input.closest('label')){
      label=document.createElement('label');
      input.before(label);label.append(input);
    }
    const isSwitch=input.hasAttribute('data-source-toggle');
    label.classList.add(isSwitch?'p-switch':'p-checkbox');
    if(isSwitch)label.classList.add('p-switch-small');
    const graphic=document.createElement('span');
    graphic.setAttribute('aria-hidden','true');
    input.after(graphic);
  });
  each('.portrait-editor .form-grid',group=>{
    group.classList.add('p-form-group');
    for(const row of group.children){
      if(!row.classList.contains('field'))continue;
      row.classList.add('p-form-row');
      row.querySelector(':scope>.field-label')?.classList.add('p-form-row-label');
    }
  });
  each('.data-table',table=>table.classList.add('p-table'));
  each('#inbox-results',list=>list.classList.add('p-list'));
  each('.search-hit',row=>row.classList.add('p-list-row'));
}

export function installPuppertino(){
  enhancePuppertino(document);
  const observer=new MutationObserver(records=>{
    const added=new Set();
    for(const record of records)for(const node of record.addedNodes){
      if(node.nodeType===1&&node.isConnected)added.add(node);
    }
    for(const node of added)enhancePuppertino(node);
  });
  observer.observe(document.body,{subtree:true,childList:true});
  return observer;
}
