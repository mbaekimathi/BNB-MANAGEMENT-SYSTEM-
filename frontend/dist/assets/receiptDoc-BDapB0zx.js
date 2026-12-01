import{R as e,f as t}from"./notifications-DliIThW5.js";import{i as n,o as r,r as i,t as a}from"./reportDoc-C7OhEvgl.js";var o=e=>({payer:e.payer,method:e.prepayment?`${e.method_label} (Prepayment)`:e.method_label,receipt:e.receipt_number||`—`,ref:e.reference,when:e.paid_at??e.created_at,amount:Number(e.amount)}),s=e=>({payer:e.guest_name,method:`Deposit`,receipt:`—`,ref:``,when:e.created_at,amount:Number(e.deposit??0)}),c=e=>new Date(e).toLocaleString([],{day:`numeric`,month:`short`,year:`numeric`,hour:`2-digit`,minute:`2-digit`}),l=t=>{let n=new Date(t.start),r=new Date(t.end),i=e=>e.toLocaleDateString([],{day:`numeric`,month:`short`,year:`numeric`}),a=e=>e.toLocaleTimeString([],{hour:`2-digit`,minute:`2-digit`});if(t.kind===`day_rest`){let o=e(t);return`${i(n)} · ${a(n)} → ${a(r)} (${o} ${o===1?`hour`:`hours`})`}return`${i(n)} → ${i(r)} · ${t.nights} ${t.nights===1?`night`:`nights`}`},u=()=>{let e=document.getElementById(`report-print`);return e||(e=document.createElement(`div`),e.id=`report-print`,document.body.appendChild(e)),e},d=`<div class="rc-dash"></div>`,f=e=>`
  <div class="rc-brand">
    ${e.photo?`<img class="rc-logo" src="${i(e.photo)}" alt="" />`:`<span class="rc-logo rc-mono">${i(n(e.name)||`HS`)}</span>`}
    <p class="rc-company">${i(e.name)}</p>
    ${e.contact?`<p class="rc-contact">${i(e.contact)}</p>`:``}
    ${e.code?`<p class="rc-contact">Branch ${i(e.code)}</p>`:``}
  </div>`,p=(e,t)=>`
  <p class="rc-title">${i(e)}</p>
  ${t.map(e=>`<p class="rc-meta">${e}</p>`).join(``)}`,m=(e,t,n=``)=>`<div class="rc-row${n}"><span>${i(e)}</span><b>${i(t)}</b></div>`,h=(e,n,r)=>`
  <div class="rc-line">
    <div class="rc-left">
      <p class="rc-what">${i(e)}</p>
      ${n?`<p class="rc-det">${i(n)}</p>`:``}
    </div>
    <b class="rc-amt">${i(t(r))}</b>
  </div>`,g=e=>{let n=Number(e.balance);return[m(`Bill`,t(e.bill)),m(`Paid`,t(e.paid)),m(n>0?`Balance due`:n<0?`Credit to guest`:`Settled`,t(Math.abs(n)),` rc-total`)].join(``)},_=e=>[e.room_name,...(e.companions??[]).map(e=>e.room_name)].filter(Boolean).join(`, `);async function v(e,n){let v=await a(),y=r(),b=[];for(let e of n){let t=b[b.length-1];t&&t[0]===e.guest?t[1].push(e):b.push([e.guest,[e]])}let x=b.length>1,S=b.map(([e,t])=>`
    ${x?`<p class="rc-who">${i(e)}</p>`:``}
    ${t.map(e=>h(e.label,e.detail,e.amount)).join(``)}`).join(``),C=[...Number(e.deposit)>0?[s(e)]:[],...(e.payments??[]).filter(e=>Number(e.amount)>0).map(o)],w=new Set(C.map(e=>e.payer)).size>1,T=C.map(e=>h(`${e.method}${e.receipt===`—`?``:` · ${e.receipt}`}`,[c(e.when),e.ref,w?`Paid by ${e.payer}`:``].filter(Boolean).join(` · `),e.amount)).join(``),E=_(e),D=(e.payments??[]).some(e=>e.method===`later`);u().innerHTML=`
    <div class="rc-doc">
      ${f(v)}
      ${d}
      ${p(`Guest receipt`,[`Booking #${e.id} · ${i(e.kind_label)} · ${i(e.status_label)}`,`Printed ${i(y)}`])}
      ${d}
      ${m(`Client`,e.guest_name)}
      ${e.guest_phone?m(`Phone`,e.guest_phone):``}
      ${E?m(E.includes(`,`)?`Rooms`:`Room`,E):``}
      ${m(`Period`,l(e))}
      ${e.created_by_name?m(`Served by`,e.created_by_name):``}
      ${d}

      <p class="rc-sec">Charges</p>
      ${S}
      ${d}
      ${m(`Total bill`,t(e.bill),` rc-total`)}
      ${C.length?`
      ${d}
      <p class="rc-sec">Payments received</p>
      ${T}
      ${d}
      ${m(`Total received`,t(e.paid),` rc-total`)}`:``}
      ${d}
      ${g(e)}
      ${d}

      ${e.tax_reference?`<p class="rc-note">Tax reference: ${i(e.tax_reference)} · VAT 16% ${i(t(e.tax))}</p>`:``}
      ${D?`<p class="rc-note">Marked pay-later — the balance is settled progressively before checkout.</p>`:``}
      <p class="rc-thanks">Thank you for staying with us</p>
      <p class="rc-meta">${i(v.name)}${v.code?` · Branch ${i(v.code)}`:``}</p>
    </div>`,window.print()}async function y(e,n,o={}){let s=await a(),h=r();u().innerHTML=`
    <div class="rc-doc">
      ${f(s)}
      ${d}
      ${p(`Payment receipt`,[`${n.receipt===`—`?``:`Receipt ${i(n.receipt)} · `}Booking #${e.id} · ${i(e.kind_label)} · ${i(e.status_label)}`,`${o.reprint?`Reprinted`:`Printed`} ${i(h)}`])}
      ${d}
      <div class="rc-amount"><span>Amount received</span><strong>${i(t(n.amount))}</strong></div>
      ${d}
      ${m(`Received from`,n.payer)}
      ${m(`Method`,n.method)}
      ${m(`Receipt no.`,n.receipt)}
      ${m(`Reference`,n.ref||`—`)}
      ${m(`Time paid`,c(n.when))}
      ${d}
      ${m(`Client`,e.guest_name)}
      ${e.guest_phone?m(`Phone`,e.guest_phone):``}
      ${e.room_name?m(`Room`,e.room_name):``}
      ${m(`Period`,l(e))}
      ${e.created_by_name?m(`Served by`,e.created_by_name):``}
      ${d}
      ${g(e)}
      ${d}

      ${e.tax_reference?`<p class="rc-note">Tax reference: ${i(e.tax_reference)} · VAT 16% ${i(t(e.tax))}</p>`:``}
      <p class="rc-thanks">Thank you for staying with us</p>
      <p class="rc-meta">${i(s.name)}${s.code?` · Branch ${i(s.code)}`:``}</p>
    </div>`,window.print()}export{o as i,y as n,v as r,s as t};