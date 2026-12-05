import{K as e,P as t}from"./notifications-CSimKV5l.js";import{i as n,o as r,r as i,t as a}from"./reportDoc-Sfn2X2qQ.js";var o=e=>({payer:e.payer,method:e.prepayment?`${e.method_label} (Prepayment)`:e.method_label,receipt:e.receipt_number||`—`,ref:e.reference,when:e.paid_at??e.created_at,amount:Number(e.amount)}),s=e=>({payer:e.guest_name,method:`Deposit`,receipt:`—`,ref:``,when:e.created_at,amount:Number(e.deposit??0)}),c=e=>new Date(e).toLocaleString([],{day:`numeric`,month:`short`,year:`numeric`,hour:`2-digit`,minute:`2-digit`}),l=e=>{let n=new Date(e.start),r=new Date(e.end),i=e=>e.toLocaleDateString([],{day:`numeric`,month:`short`,year:`numeric`}),a=e=>e.toLocaleTimeString([],{hour:`2-digit`,minute:`2-digit`});if(e.kind===`day_rest`){let o=t(e);return`${i(n)} · ${a(n)} → ${a(r)} (${o} ${o===1?`hour`:`hours`})`}return`${i(n)} → ${i(r)} · ${e.nights} ${e.nights===1?`night`:`nights`}`},u=()=>{let e=document.getElementById(`report-print`);return e||(e=document.createElement(`div`),e.id=`report-print`,document.body.appendChild(e)),e},d=`<div class="rc-dash"></div>`,f=96/25.4,p=async e=>{await Promise.all(Array.from(e.querySelectorAll(`img`)).map(e=>e.complete?null:new Promise(t=>{e.onload=e.onerror=()=>t()}))),await document.fonts?.ready;let t=e.firstElementChild;if(!t)return null;e.style.cssText=`display:block; position:fixed; top:0; left:0; width:80mm; visibility:hidden`;let n=t.getBoundingClientRect().height/f+3;e.style.cssText=``;let r=document.createElement(`style`);return r.textContent=`@media print { body { margin: 0 } } @page { size: 80mm ${n.toFixed(1)}mm; margin: 0 }`,document.head.appendChild(r),r},m=async()=>{let e=await p(u()),t=()=>e?.remove();window.addEventListener(`afterprint`,t,{once:!0}),window.print(),window.removeEventListener(`afterprint`,t),t()},h=e=>`
  <div class="rc-brand">
    ${e.photo?`<img class="rc-logo" src="${i(e.photo)}" alt="" />`:`<span class="rc-logo rc-mono">${i(n(e.name)||`HS`)}</span>`}
    <p class="rc-company">${i(e.name)}</p>
    ${e.contact?`<p class="rc-contact">${i(e.contact)}</p>`:``}
    ${e.code?`<p class="rc-contact">Branch ${i(e.code)}</p>`:``}
  </div>`,g=(e,t)=>`
  <p class="rc-title">${i(e)}</p>
  ${t.map(e=>`<p class="rc-meta">${e}</p>`).join(``)}`,_=(e,t,n=``)=>`<div class="rc-row${n}"><span>${i(e)}</span><b>${i(t)}</b></div>`,v=e=>e?`<div class="rc-room"><span>${e.includes(`,`)?`Rooms`:`Room`}</span><b>${i(e)}</b></div>`:``,y=(t,n,r)=>`
  <div class="rc-line">
    <div class="rc-left">
      <p class="rc-what">${i(t)}</p>
      ${n?`<p class="rc-det">${i(n)}</p>`:``}
    </div>
    <b class="rc-amt">${i(e(r))}</b>
  </div>`,b=t=>{let n=Number(t.balance);return _(n>0?`Balance due`:n<0?`Credit to guest`:`Settled`,e(Math.abs(n)),` rc-total`)},x=e=>[e.room_name,...(e.companions??[]).map(e=>e.room_name)].filter(Boolean).join(`, `);async function S(t,n){let f=await a(),p=r(),S=[];for(let e of n){let t=S[S.length-1];t&&t[0]===e.guest?t[1].push(e):S.push([e.guest,[e]])}let C=S.length>1,w=S.map(([e,t])=>`
    ${C?`<p class="rc-who">${i(e)}</p>`:``}
    ${t.map(e=>y(e.label,e.detail,e.amount)).join(``)}`).join(``),T=[...Number(t.deposit)>0?[s(t)]:[],...(t.payments??[]).filter(e=>Number(e.amount)>0&&!e.voided_at).map(o)],E=new Set(T.map(e=>e.payer)).size>1,D=T.map(e=>y(`${e.method}${e.receipt===`—`?``:` · ${e.receipt}`}`,[c(e.when),E?`Paid by ${e.payer}`:``].filter(Boolean).join(` · `),e.amount)).join(``),O=x(t),k=(t.payments??[]).some(e=>e.method===`later`);u().innerHTML=`
    <div class="rc-doc">
      ${h(f)}
      ${d}
      ${g(`Guest receipt`,[i(t.kind_label),`Printed ${i(p)}`])}
      <p class="rc-ref">Booking #${t.id}</p>
      ${d}
      ${_(`Client`,t.guest_name)}
      ${v(O)}
      ${_(`Period`,l(t))}
      ${d}

      <p class="rc-sec">Charges</p>
      ${w}
      ${_(`Total bill`,e(t.bill),` rc-total`)}
      ${T.length?`
      ${d}
      <p class="rc-sec">Payments received</p>
      ${D}
      ${_(`Total paid`,e(t.paid),` rc-total`)}`:``}
      ${d}
      ${b(t)}
      ${d}

      ${t.tax_reference?`<p class="rc-note">Tax reference: ${i(t.tax_reference)} · VAT 16% ${i(e(t.tax))}</p>`:``}
      ${k?`<p class="rc-note">Marked pay-later — the balance is settled progressively before checkout.</p>`:``}
      <p class="rc-thanks">Thank you for staying with us</p>
      <p class="rc-meta">${i(f.name)}${f.code?` · Branch ${i(f.code)}`:``}</p>
    </div>`,await m()}async function C(t,n,o={}){let s=await a(),f=r(),p=x(t);u().innerHTML=`
    <div class="rc-doc">
      ${h(s)}
      ${d}
      ${g(`Payment receipt`,[`Booking #${t.id}`,`${o.reprint?`Reprinted`:`Printed`} ${i(f)}`])}
      <p class="rc-ref">${n.receipt===`—`?`Booking #${t.id}`:`Receipt ${i(n.receipt)}`}</p>
      ${d}
      <div class="rc-amount"><span>Amount received</span><strong>${i(e(n.amount))}</strong></div>
      ${d}
      ${_(`Received from`,n.payer)}
      ${_(`Method`,n.method)}
      ${_(`Reference`,n.ref||`—`)}
      ${_(`Time paid`,c(n.when))}
      ${d}
      ${_(`Client`,t.guest_name)}
      ${v(p)}
      ${_(`Period`,l(t))}
      ${d}
      ${b(t)}
      ${d}

      ${t.tax_reference?`<p class="rc-note">Tax reference: ${i(t.tax_reference)} · VAT 16% ${i(e(t.tax))}</p>`:``}
      <p class="rc-thanks">Thank you for staying with us</p>
      <p class="rc-meta">${i(s.name)}${s.code?` · Branch ${i(s.code)}`:``}</p>
    </div>`,await m()}export{o as i,C as n,S as r,s as t};