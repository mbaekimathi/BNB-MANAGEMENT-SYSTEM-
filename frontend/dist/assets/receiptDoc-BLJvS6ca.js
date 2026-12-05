import{K as e,P as t}from"./notifications-V4ihEPgg.js";import{i as n,o as r,r as i,t as a}from"./reportDoc-QAtw9tZw.js";var o=e=>({payer:e.payer,method:e.prepayment?`${e.method_label} (Prepayment)`:e.method_label,receipt:e.receipt_number||`—`,ref:e.reference,when:e.paid_at??e.created_at,amount:Number(e.amount)}),s=e=>({payer:e.guest_name,method:`Deposit`,receipt:`—`,ref:``,when:e.created_at,amount:Number(e.deposit??0)}),c=e=>new Date(e).toLocaleString([],{day:`numeric`,month:`short`,year:`numeric`,hour:`2-digit`,minute:`2-digit`}),l=e=>{let n=new Date(e.start),r=new Date(e.end),i=e=>e.toLocaleDateString([],{day:`numeric`,month:`short`,year:`numeric`}),a=e=>e.toLocaleTimeString([],{hour:`2-digit`,minute:`2-digit`});if(e.kind===`day_rest`){let o=t(e);return`${i(n)} · ${a(n)} → ${a(r)} (${o} ${o===1?`hour`:`hours`})`}return`${i(n)} → ${i(r)} · ${e.nights} ${e.nights===1?`night`:`nights`}`},u=()=>{let e=document.getElementById(`report-print`);return e||(e=document.createElement(`div`),e.id=`report-print`,document.body.appendChild(e)),e},d=`<div class="rc-dash"></div>`,f=e=>`
  <div class="rc-brand">
    ${e.photo?`<img class="rc-logo" src="${i(e.photo)}" alt="" />`:`<span class="rc-logo rc-mono">${i(n(e.name)||`HS`)}</span>`}
    <p class="rc-company">${i(e.name)}</p>
    ${e.contact?`<p class="rc-contact">${i(e.contact)}</p>`:``}
    ${e.code?`<p class="rc-contact">Branch ${i(e.code)}</p>`:``}
  </div>`,p=(e,t)=>`
  <p class="rc-title">${i(e)}</p>
  ${t.map(e=>`<p class="rc-meta">${e}</p>`).join(``)}`,m=(e,t,n=``)=>`<div class="rc-row${n}"><span>${i(e)}</span><b>${i(t)}</b></div>`,h=e=>e?`<div class="rc-room"><span>${e.includes(`,`)?`Rooms`:`Room`}</span><b>${i(e)}</b></div>`:``,g=(t,n,r)=>`
  <div class="rc-line">
    <div class="rc-left">
      <p class="rc-what">${i(t)}</p>
      ${n?`<p class="rc-det">${i(n)}</p>`:``}
    </div>
    <b class="rc-amt">${i(e(r))}</b>
  </div>`,_=t=>{let n=Number(t.balance);return m(n>0?`Balance due`:n<0?`Credit to guest`:`Settled`,e(Math.abs(n)),` rc-total`)},v=e=>[e.room_name,...(e.companions??[]).map(e=>e.room_name)].filter(Boolean).join(`, `);async function y(t,n){let y=await a(),b=r(),x=[];for(let e of n){let t=x[x.length-1];t&&t[0]===e.guest?t[1].push(e):x.push([e.guest,[e]])}let S=x.length>1,C=x.map(([e,t])=>`
    ${S?`<p class="rc-who">${i(e)}</p>`:``}
    ${t.map(e=>g(e.label,e.detail,e.amount)).join(``)}`).join(``),w=[...Number(t.deposit)>0?[s(t)]:[],...(t.payments??[]).filter(e=>Number(e.amount)>0).map(o)],T=new Set(w.map(e=>e.payer)).size>1,E=w.map(e=>g(`${e.method}${e.receipt===`—`?``:` · ${e.receipt}`}`,[c(e.when),T?`Paid by ${e.payer}`:``].filter(Boolean).join(` · `),e.amount)).join(``),D=v(t),O=(t.payments??[]).some(e=>e.method===`later`);u().innerHTML=`
    <div class="rc-doc">
      ${f(y)}
      ${d}
      ${p(`Guest receipt`,[`Booking #${t.id} · ${i(t.kind_label)}`,`Printed ${i(b)}`])}
      ${d}
      ${m(`Client`,t.guest_name)}
      ${h(D)}
      ${m(`Period`,l(t))}
      ${d}

      <p class="rc-sec">Charges</p>
      ${C}
      ${m(`Total bill`,e(t.bill),` rc-total`)}
      ${w.length?`
      ${d}
      <p class="rc-sec">Payments received</p>
      ${E}
      ${m(`Total paid`,e(t.paid),` rc-total`)}`:``}
      ${d}
      ${_(t)}
      ${d}

      ${t.tax_reference?`<p class="rc-note">Tax reference: ${i(t.tax_reference)} · VAT 16% ${i(e(t.tax))}</p>`:``}
      ${O?`<p class="rc-note">Marked pay-later — the balance is settled progressively before checkout.</p>`:``}
      <p class="rc-thanks">Thank you for staying with us</p>
      <p class="rc-meta">${i(y.name)}${y.code?` · Branch ${i(y.code)}`:``}</p>
    </div>`,window.print()}async function b(t,n,o={}){let s=await a(),g=r(),y=v(t);u().innerHTML=`
    <div class="rc-doc">
      ${f(s)}
      ${d}
      ${p(`Payment receipt`,[`${n.receipt===`—`?``:`Receipt ${i(n.receipt)} · `}Booking #${t.id}`,`${o.reprint?`Reprinted`:`Printed`} ${i(g)}`])}
      ${d}
      <div class="rc-amount"><span>Amount received</span><strong>${i(e(n.amount))}</strong></div>
      ${d}
      ${m(`Received from`,n.payer)}
      ${m(`Method`,n.method)}
      ${m(`Reference`,n.ref||`—`)}
      ${m(`Time paid`,c(n.when))}
      ${d}
      ${m(`Client`,t.guest_name)}
      ${h(y)}
      ${m(`Period`,l(t))}
      ${d}
      ${_(t)}
      ${d}

      ${t.tax_reference?`<p class="rc-note">Tax reference: ${i(t.tax_reference)} · VAT 16% ${i(e(t.tax))}</p>`:``}
      <p class="rc-thanks">Thank you for staying with us</p>
      <p class="rc-meta">${i(s.name)}${s.code?` · Branch ${i(s.code)}`:``}</p>
    </div>`,window.print()}export{o as i,b as n,y as r,s as t};