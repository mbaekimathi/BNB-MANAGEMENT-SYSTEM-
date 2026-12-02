import{U as e,p as t}from"./notifications-Df6lxVvp.js";import{i as n,o as r,r as i,t as a}from"./reportDoc-BM8jXiia.js";var o=e=>({payer:e.payer,method:e.prepayment?`${e.method_label} (Prepayment)`:e.method_label,receipt:e.receipt_number||`—`,ref:e.reference,when:e.paid_at??e.created_at,amount:Number(e.amount)}),s=e=>({payer:e.guest_name,method:`Deposit`,receipt:`—`,ref:``,when:e.created_at,amount:Number(e.deposit??0)}),c=e=>new Date(e).toLocaleString([],{day:`numeric`,month:`short`,year:`numeric`,hour:`2-digit`,minute:`2-digit`}),l=t=>{let n=new Date(t.start),r=new Date(t.end),i=e=>e.toLocaleDateString([],{day:`numeric`,month:`short`,year:`numeric`}),a=e=>e.toLocaleTimeString([],{hour:`2-digit`,minute:`2-digit`});if(t.kind===`day_rest`){let o=e(t);return`${i(n)} · ${a(n)} → ${a(r)} (${o} ${o===1?`hour`:`hours`})`}return`${i(n)} → ${i(r)} · ${t.nights} ${t.nights===1?`night`:`nights`}`},u=()=>{let e=document.getElementById(`report-print`);return e||(e=document.createElement(`div`),e.id=`report-print`,document.body.appendChild(e)),e},d=`<div class="rc-dash"></div>`,f=e=>`
  <div class="rc-brand">
    ${e.photo?`<img class="rc-logo" src="${i(e.photo)}" alt="" />`:`<span class="rc-logo rc-mono">${i(n(e.name)||`HS`)}</span>`}
    <p class="rc-company">${i(e.name)}</p>
    ${e.contact?`<p class="rc-contact">${i(e.contact)}</p>`:``}
    ${e.code?`<p class="rc-contact">Branch ${i(e.code)}</p>`:``}
  </div>`,p=(e,t)=>`
  <p class="rc-title">${i(e)}</p>
  ${t.map(e=>`<p class="rc-meta">${e}</p>`).join(``)}`,m=(e,t,n=``)=>`<div class="rc-row${n}"><span>${i(e)}</span><b>${i(t)}</b></div>`,h=e=>e?`<div class="rc-room"><span>${e.includes(`,`)?`Rooms`:`Room`}</span><b>${i(e)}</b></div>`:``,g=(e,n,r)=>`
  <div class="rc-line">
    <div class="rc-left">
      <p class="rc-what">${i(e)}</p>
      ${n?`<p class="rc-det">${i(n)}</p>`:``}
    </div>
    <b class="rc-amt">${i(t(r))}</b>
  </div>`,_=e=>{let n=Number(e.balance);return m(n>0?`Balance due`:n<0?`Credit to guest`:`Settled`,t(Math.abs(n)),` rc-total`)},v=e=>[e.room_name,...(e.companions??[]).map(e=>e.room_name)].filter(Boolean).join(`, `);async function y(e,n){let y=await a(),b=r(),x=[];for(let e of n){let t=x[x.length-1];t&&t[0]===e.guest?t[1].push(e):x.push([e.guest,[e]])}let S=x.length>1,C=x.map(([e,t])=>`
    ${S?`<p class="rc-who">${i(e)}</p>`:``}
    ${t.map(e=>g(e.label,e.detail,e.amount)).join(``)}`).join(``),w=[...Number(e.deposit)>0?[s(e)]:[],...(e.payments??[]).filter(e=>Number(e.amount)>0).map(o)],T=new Set(w.map(e=>e.payer)).size>1,E=w.map(e=>g(`${e.method}${e.receipt===`—`?``:` · ${e.receipt}`}`,[c(e.when),T?`Paid by ${e.payer}`:``].filter(Boolean).join(` · `),e.amount)).join(``),D=v(e),O=(e.payments??[]).some(e=>e.method===`later`);u().innerHTML=`
    <div class="rc-doc">
      ${f(y)}
      ${d}
      ${p(`Guest receipt`,[`Booking #${e.id} · ${i(e.kind_label)}`,`Printed ${i(b)}`])}
      ${d}
      ${m(`Client`,e.guest_name)}
      ${h(D)}
      ${m(`Period`,l(e))}
      ${d}

      <p class="rc-sec">Charges</p>
      ${C}
      ${m(`Total bill`,t(e.bill),` rc-total`)}
      ${w.length?`
      ${d}
      <p class="rc-sec">Payments received</p>
      ${E}
      ${m(`Total paid`,t(e.paid),` rc-total`)}`:``}
      ${d}
      ${_(e)}
      ${d}

      ${e.tax_reference?`<p class="rc-note">Tax reference: ${i(e.tax_reference)} · VAT 16% ${i(t(e.tax))}</p>`:``}
      ${O?`<p class="rc-note">Marked pay-later — the balance is settled progressively before checkout.</p>`:``}
      <p class="rc-thanks">Thank you for staying with us</p>
      <p class="rc-meta">${i(y.name)}${y.code?` · Branch ${i(y.code)}`:``}</p>
    </div>`,window.print()}async function b(e,n,o={}){let s=await a(),g=r(),y=v(e);u().innerHTML=`
    <div class="rc-doc">
      ${f(s)}
      ${d}
      ${p(`Payment receipt`,[`${n.receipt===`—`?``:`Receipt ${i(n.receipt)} · `}Booking #${e.id}`,`${o.reprint?`Reprinted`:`Printed`} ${i(g)}`])}
      ${d}
      <div class="rc-amount"><span>Amount received</span><strong>${i(t(n.amount))}</strong></div>
      ${d}
      ${m(`Received from`,n.payer)}
      ${m(`Method`,n.method)}
      ${m(`Reference`,n.ref||`—`)}
      ${m(`Time paid`,c(n.when))}
      ${d}
      ${m(`Client`,e.guest_name)}
      ${h(y)}
      ${m(`Period`,l(e))}
      ${d}
      ${_(e)}
      ${d}

      ${e.tax_reference?`<p class="rc-note">Tax reference: ${i(e.tax_reference)} · VAT 16% ${i(t(e.tax))}</p>`:``}
      <p class="rc-thanks">Thank you for staying with us</p>
      <p class="rc-meta">${i(s.name)}${s.code?` · Branch ${i(s.code)}`:``}</p>
    </div>`,window.print()}export{o as i,b as n,y as r,s as t};