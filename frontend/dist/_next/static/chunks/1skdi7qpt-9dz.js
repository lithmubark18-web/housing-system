(globalThis.TURBOPACK||(globalThis.TURBOPACK=[])).push(["object"==typeof document?document.currentScript:void 0,24914,e=>{"use strict";var t=e.i(91392);let a=[{key:"department",label:"اعتماد الإدارة",field:"departmentApprover",at:"departmentApprovedAt"},{key:"security",label:"الاعتماد الأمني",field:"securityApprover",at:"securityApprovedAt"},{key:"visitor",label:"اعتماد الزوار",field:"visitorApprover",at:"visitorApprovedAt"},{key:"housing",label:"اعتماد السكن",field:"housingApprover",at:"housingApprovedAt"}];function o(e){return String(e??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")}e.s(["printGuestOfficialForm",0,function(e){let a=e.formNo||"غير مُصدَر",r=e.housing?[["المبنى",e.housing.buildingName||"—"],["الغرفة",e.housing.roomName||"—"],["السرير",e.housing.bedLabel||"—"],["نوع السكن","external"===e.housing.housingType?"خارجي":"داخلي"]]:[],i=[["اسم الزائر",e.name],["رقم البطاقة",e.cardNumber||"—"],["تاريخ الميلاد",e.birthDate?(0,t.formatDate)(e.birthDate):"—"],["مكان الميلاد",e.birthPlace||"—"],["من جهة",e.fromPlace||"—"],["الإدارة",e.department||"—"],["جهة الاعتماد",e.approvalBy||"—"],["غرض الزيارة",e.visitPurpose||"—"],["بداية الإقامة",e.startDate?(0,t.formatDate)(e.startDate):"—"],["عدد الأيام",null!=e.days?String(e.days):"—"],["نهاية الإقامة",e.endDate?(0,t.formatDate)(e.endDate):"—"],["الحالة",e.statusLabel||String(e.status??"")]],n=(e.extensions||[]).map(e=>`<li>تمديد ${o(String(e.days))} يوم — ${o(e.approvalBy||"النظام")}${!1===e.sameHousing&&e.newBedLabel?` → سرير جديد: ${o(e.newBedLabel)}`:""} \xb7 ${o(e.at?(0,t.formatDateTime)(e.at):"—")}${e.reason?` (${o(e.reason)})`:""}</li>`).join(""),d="ended"===e.status?`<tr><td>إنهاء الإقامة</td><td>${o(e.endDate?(0,t.formatDate)(e.endDate):"—")}${e.endedBy?` \xb7 بواسطة ${o(e.endedBy)}`:""}${e.endReason?` \xb7 السبب: ${o(e.endReason)}`:""}</td></tr>`:"",l=`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>${o(a)}</title><style>
  body{font-family:"Segoe UI",Tahoma,Arial,sans-serif;margin:28px;color:#17202b}
  .sheet{max-width:820px;margin:0 auto;border:1px solid #b9c6d6;border-radius:10px;padding:26px 30px}
  .head{display:flex;justify-content:space-between;border-bottom:2px solid #7c4dbe;padding-bottom:10px}
  .head h1{font-size:19px;margin:0 0 4px;color:#3a2566}
  .head small{color:#5c6b7c}
  .form-no{font-size:15px;font-weight:800;color:#7c4dbe;white-space:nowrap}
  h2{font-size:14px;color:#3a2566;border-inline-start:4px solid #7c4dbe;padding-inline-start:8px;margin:20px 0 8px}
  table{width:100%;border-collapse:collapse;font-size:13px}
  .data td{border:1px solid #ddd4ec;padding:7px 10px}
  .data td:first-child{background:#f7f4fc;width:32%;font-weight:700;color:#4a3573}
  .muted{color:#8794a5}
  ul{margin:6px 0;padding-inline-start:20px;font-size:12.5px}
  .sign{display:flex;justify-content:space-between;margin-top:34px;font-size:12.5px;color:#33475e}
  .sign b{display:block;margin-top:32px;border-top:1px solid #95a3b4;padding-top:4px;text-align:center}
  footer{margin-top:18px;font-size:11px;color:#8794a5;text-align:center}
  @media print{body{margin:10mm}}
</style></head><body><div class="sheet">
  <div class="head">
    <div>
      <h1>نظام إدارة السكن — نموذج تسكين زائر</h1>
      <small>الإدارة: ${o(e.department||"—")} \xb7 جهة الاعتماد: ${o(e.approvalBy||"—")}</small>
    </div>
    <div class="form-no">${o(a)}</div>
  </div>

  <h2>أولاً: بيانات الزائر</h2>
  <table class="data">
    ${i.map(([e,t])=>`<tr><td>${o(e)}</td><td>${o(t)}</td></tr>`).join("")}
  </table>

  ${r.length?`<h2>ثانياً: التسكين</h2><table class="data">${r.map(([e,t])=>`<tr><td>${o(e)}</td><td>${o(t)}</td></tr>`).join("")}</table>`:'<p class="muted">لم يتم تسكين الزائر بعد.</p>'}

  ${n?`<h2>التمديدات</h2><ul>${n}</ul>`:""}
  ${d?`<table class="data" style="margin-top:10px">${d}</table>`:""}

  <div class="sign">
    <span>توقيع مراقب الزوار<b></b></span>
    <span>توقيع أمين السكن<b></b></span>
    <span>توقيع الزائر<b></b></span>
  </div>
  <footer>نظام إدارة السكن \xb7 نموذج مؤرشف للطباعة الورقية أو حفظه PDF (طباعة → حفظ كـ PDF)</footer>
</div>
<script>window.onload=function(){setTimeout(function(){window.print();},150);}</script>
</body></html>`,s=window.open("","_blank","width=900,height=700");if(!s){let e=new Blob([l],{type:"text/html;charset=utf-8"}),t=URL.createObjectURL(e),o=document.createElement("a");o.href=t,o.download=`guest-form-${a}.html`,o.click(),URL.revokeObjectURL(t);return}s.document.open(),s.document.write(l),s.document.close()},"printOfficialRequestForm",0,function(e){let r="new_worker"===e.requestType,i=String(e.employeeCode||"").trim(),n=String(e.housingCode||"").trim(),d=i&&n?i===n?"الأكواد مطابقة":"الأكواد مختلفة":i?"كود مراقب السكن لم يُدخل":"",l=e.formNo||"غير مُصدَر (يُثبَّت عند الاكتمال)",s=(0,t.formatDateTime)(e.createdAt),p=[["اسم العامل",e.workerName],["نوع الطلب",r?"تسكين عامل إضافي":"استبعاد عامل"],["رقم البطاقة",e.workerCardNumber||"—"],["الرقم الوظيفي",e.employeeCode||"—"],["المسمى الوظيفي",e.jobTitle||"—"],["تاريخ الميلاد",e.workerBirthDate?(0,t.formatDate)(e.workerBirthDate):"—"],["مكان الميلاد",e.workerBirthPlace||"—"]];r?(p.push(["المتعهد/المقاول",e.contractorName]),p.push(["إدارة المتعهد",e.contractor?.department||"—"]),p.push(["السكن المخصّص",e.bedLabel?`${e.bedLabel}${e.roomName?` — غرفة ${e.roomName}`:""}`:"—"]),p.push(["كود مراقب الزوار",i||"—"]),p.push(["كود مراقب السكن",n||"—"]),d&&p.push(["حالة الأكواد",d])):(p.push(["المتعهد/المقاول",e.contractorName]),p.push(["سبب الاستبعاد",e.reason||e.reviewNotes||"—"]));let c=(e.history||[]).map((e,a)=>`<li><b>${o(e.by||"النظام")}</b> — ${o("approved"===e.action?"اعتماد":"rejected"===e.action?"رفض":"إرسال")} مرحلة ${o(e.stage)}${e.notes?` (${o(e.notes)})`:""} \xb7 ${o((0,t.formatDateTime)(e.at))}</li>`).join(""),h=`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>${o(l)}</title><style>
  body{font-family:"Segoe UI",Tahoma,Arial,sans-serif;margin:28px;color:#17202b}
  .sheet{max-width:820px;margin:0 auto;border:1px solid #b9c6d6;border-radius:10px;padding:26px 30px}
  .head{display:flex;justify-content:space-between;border-bottom:2px solid #1769e0;padding-bottom:10px}
  .head h1{font-size:19px;margin:0 0 4px;color:#0f2b52}
  .head small{color:#5c6b7c}
  .form-no{font-size:15px;font-weight:800;color:#1769e0;white-space:nowrap}
  h2{font-size:14px;color:#0f2b52;border-inline-start:4px solid #1769e0;padding-inline-start:8px;margin:20px 0 8px}
  table{width:100%;border-collapse:collapse;font-size:13px}
  .data td{border:1px solid #d7dfe8;padding:7px 10px}
  .data td:first-child{background:#f4f7fb;width:32%;font-weight:700;color:#28425e}
  .stages th,.stages td{border:1px solid #d7dfe8;padding:7px 10px;text-align:right;font-size:12.5px}
  .stages th{background:#eef4ff;color:#28425e}
  .muted{color:#8794a5}
  ul{margin:6px 0;padding-inline-start:20px;font-size:12.5px}
  .sign{display:flex;justify-content:space-between;margin-top:34px;font-size:12.5px;color:#33475e}
  .sign b{display:block;margin-top:32px;border-top:1px solid #95a3b4;padding-top:4px;text-align:center}
  footer{margin-top:18px;font-size:11px;color:#8794a5;text-align:center}
  @media print{body{margin:10mm}.page-break{page-break-after:always}}
</style></head><body><div class="sheet">
  <div class="head">
    <div>
      <h1>نظام إدارة السكن — نموذج ${r?"تسكين عامل":"استبعاد عامل"}</h1>
      <small>تاريخ الإنشاء: ${o(s)} \xb7 المتعهد: ${o(e.contractorName)}${e.contractor?.department?` — ${o(e.contractor.department)}`:""}</small>
    </div>
    <div class="form-no">${o(l)}</div>
  </div>

  <h2>أولاً: بيانات العامل</h2>
  <table class="data">
    ${p.map(([e,t])=>`<tr><td>${o(e)}</td><td>${o(t)}</td></tr>`).join("")}
  </table>

  <h2>ثانياً: مسار الاعتمادات</h2>
  <table class="stages">
    <thead><tr><th>المرحلة</th><th>الاعتماد باسم</th><th>التاريخ والوقت</th><th>ملاحظات</th></tr></thead>
    <tbody>
      ${a.filter(e=>r||"housing"!==e.key).map(a=>{let r=String(e[a.field]||"")||"—",i=(0,t.formatDateTime)(function(e,t,a="approved"){let o=(e||[]).find(e=>e.stage===t&&e.action===a);return o?.at||""}(e.history,a.key))||String(e[a.at]||"")||"—",n=(e.history||[]).find(e=>e.stage===a.key&&"approved"===e.action)?.notes||"",d=void 0!==e.doneNotified?"✓":"";return`<tr><td>${o(a.label)}</td><td>${"—"===o(r)?'<span class="muted">لم يكتمل بعد</span>':o(r)+d}</td><td>${o(i)}</td><td>${o(n)}</td></tr>`}).join("")}
      <tr><td>الحالة النهائية</td><td colspan="3"><b>${o("done"===e.stage?"مكتمل":"rejected"===e.stage?"مرفوض":`قيد ${o(e.stageLabel||e.stage)}`)}</b>${e.reviewedAt&&"done"===e.stage?` \xb7 آخر مراجعة: ${o((0,t.formatDateTime)(e.reviewedAt))}`:""}</td></tr>
    </tbody>
  </table>

  ${Array.isArray(e.previousExclusions)&&e.previousExclusions.length>0?`<h2>ثالثاً: سجل الاستبعاد السابق</h2><ul>${e.previousExclusions.map(e=>`<li>${o(e.contractor||"متعهد")} \xb7 ${o(e.at?(0,t.formatDate)(e.at):"تاريخ غير محدد")} \xb7 السبب: ${o(e.reason)}</li>`).join("")}</ul>`:""}

  ${(e.history||[]).length?`<h2>سجل الحركة</h2><ul>${c}</ul>`:""}

  <div class="sign">
    <span>توقيع المتعهد/المقاول<b></b></span>
    <span>توقيع مدير الإدارة<b></b></span>
    <span>توقيع مشرف السكن<b></b></span>
  </div>
  <footer>نظام إدارة السكن \xb7 نموذج مؤرشف للطباعة الورقية أو حفظه PDF (طباعة → حفظ كـ PDF)</footer>
</div>
<script>window.onload=function(){setTimeout(function(){window.print();},150);}</script>
</body></html>`,m=window.open("","_blank","width=900,height=700");if(!m){let t=new Blob([h],{type:"text/html;charset=utf-8"}),a=URL.createObjectURL(t),o=document.createElement("a");o.href=a,o.download=`form-${l||e.id}.html`,o.click(),URL.revokeObjectURL(a);return}m.document.open(),m.document.write(h),m.document.close()}])},58500,e=>{"use strict";let t=(0,e.i(75254).default)("bed-double",[["path",{d:"M2 20v-8a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v8",key:"1k78r4"}],["path",{d:"M4 10V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4",key:"fb3tl2"}],["path",{d:"M12 4v6",key:"1dcgq2"}],["path",{d:"M2 18h20",key:"ajqnye"}]]);e.s(["BedDouble",0,t],58500)},95468,e=>{"use strict";let t=(0,e.i(75254).default)("circle-check",[["circle",{cx:"12",cy:"12",r:"10",key:"1mglay"}],["path",{d:"m9 12 2 2 4-4",key:"dzmm74"}]]);e.s(["CheckCircle2",0,t],95468)},73884,e=>{"use strict";let t=(0,e.i(75254).default)("circle-x",[["circle",{cx:"12",cy:"12",r:"10",key:"1mglay"}],["path",{d:"m15 9-6 6",key:"1uzhvr"}],["path",{d:"m9 9 6 6",key:"z0biqf"}]]);e.s(["XCircle",0,t],73884)},75787,e=>{"use strict";let t=(0,e.i(75254).default)("door-open",[["path",{d:"M11 20H2",key:"nlcfvz"}],["path",{d:"M11 4.562v16.157a1 1 0 0 0 1.242.97L19 20V5.562a2 2 0 0 0-1.515-1.94l-4-1A2 2 0 0 0 11 4.561z",key:"au4z13"}],["path",{d:"M11 4H8a2 2 0 0 0-2 2v14",key:"74r1mk"}],["path",{d:"M14 12h.01",key:"1jfl7z"}],["path",{d:"M22 20h-3",key:"vhrsz"}]]);e.s(["DoorOpen",0,t],75787)},40160,56114,e=>{"use strict";let t=(0,e.i(75254).default)("download",[["path",{d:"M12 15V3",key:"m9g1x1"}],["path",{d:"M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4",key:"ih7n3h"}],["path",{d:"m7 10 5 5 5-5",key:"brsn70"}]]);e.s(["Download",0,t],40160);var a=e.i(83176);function o(e){return String(e??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}function r(e){return"<Row>"+e.map(e=>{let t=e.type||"String",a=e.style?` ss:StyleID="${e.style}"`:"";return`<Cell${a}><Data ss:Type="${t}">${o(e.value)}</Data></Cell>`}).join("")+"</Row>"}function i(){return'<?xml version="1.0" encoding="UTF-8"?>\r\n<?mso-application progid="Excel.Sheet"?>\r\n<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">'}function n(){return'<Styles><Style ss:ID="title"><Font ss:Bold="1" ss:Size="14" ss:Color="#0F2B52"/><Alignment ss:Horizontal="Center" ss:Vertical="Center"/></Style><Style ss:ID="hdr"><Font ss:Bold="1" ss:Color="#FFFFFF" ss:Size="11"/><Interior ss:Color="#1769E0" ss:Pattern="Solid"/><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:WrapText="1"/></Style><Style ss:ID="alt"><Interior ss:Color="#F4F7FB" ss:Pattern="Solid"/><Alignment ss:Horizontal="Right" ss:WrapText="1"/></Style></Styles>'}function d(){let e=window.HousingApp;return e&&"object"==typeof e?e:null}function l(e,t,o,r=!0){let i=r?`\ufeff${t}`:t;if((0,a.isNativePlatform)()){let a=d();if(a&&"function"==typeof a.openFile)return void a.openFile(e,o,function(e){let t=new TextEncoder().encode(`\ufeff${e}`),a="";for(let e=0;e<t.length;e+=32768)a+=String.fromCharCode(...Array.from(t.subarray(e,e+32768)));return btoa(a)}(t))}let n=new Blob([i],{type:`${o};charset=utf-8`}),s=URL.createObjectURL(n),p=document.createElement("a");p.href=s,p.download=e,document.body.appendChild(p),p.click(),document.body.removeChild(p),setTimeout(()=>URL.revokeObjectURL(s),3e3)}let s=`
 *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
 body{font-family:"Segoe UI",Tahoma,Arial,sans-serif;margin:22px;color:#17202b;direction:rtl}
 .report-head{background:linear-gradient(135deg,#0f2b52 0%,#1769e0 100%);color:#fff;border-radius:14px;padding:18px 20px 14px;margin-bottom:14px}
 .report-head h1{font-size:20px;margin:0 0 8px;color:#fff;line-height:1.5}
 .meta{display:flex;flex-wrap:wrap;gap:6px}
 .meta-item{background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.28);border-radius:999px;padding:3px 11px;font-size:12px;line-height:1.9;white-space:nowrap}
 h2{font-size:15px;margin:20px 0 4px;color:#0f2b52;padding:7px 10px;background:#eaf2ff;border-inline-start:5px solid #1769e0;border-radius:8px}
 table{width:100%;border-collapse:collapse;font-size:12px;margin-top:8px;box-shadow:0 1px 4px rgba(20,35,55,.08)}
 th,td{border:1px solid #cfd6dd;padding:7px 9px;text-align:right;line-height:1.7}
 th{background:linear-gradient(180deg,#1b74ea,#1769e0);color:#fff;font-weight:700;border-color:#1769e0;white-space:nowrap}
 tbody tr:nth-child(even) td{background:#f4f7fb}
 thead{display:table-header-group}
 tbody tr{page-break-inside:avoid}
 .empty{color:#6d7a8a;text-align:center;padding:14px}
 @media print{body{margin:10mm}.report-head{border-radius:10px}}
`;function p(e,t,r,i=""){let n=r.map(e=>{let t=e.headers.map(e=>`<th>${o(e)}</th>`).join(""),a=e.rows.map(e=>`<tr>${e.map(e=>`<td>${o(e)}</td>`).join("")}</tr>`).join(""),r=e.heading?`<h2>${o(e.heading)}</h2>`:"",i=`<tr><td colspan="${e.headers.length}" class="empty">لا توجد بيانات</td></tr>`;return`${r}<table><thead><tr>${t}</tr></thead><tbody>${a||i}</tbody></table>`}).join(""),l=t.filter(Boolean).map(e=>`<span class="meta-item">${o(e)}</span>`).join(""),c=`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>${o(e)}</title>
<style>${s}</style></head><body><div class="report-head"><h1>${o(e)}</h1><div class="meta">${l}</div></div>${i}${n}</body></html>`,h=d();if(h&&"function"==typeof h.printHtml)return h.printHtml(e,c),!0;if((0,a.isNativePlatform)()){let e=document.getElementById("housing-print-frame");e||((e=document.createElement("iframe")).id="housing-print-frame",e.style.cssText="position:fixed;left:0;top:0;width:0;height:0;border:0;visibility:hidden;",document.body.appendChild(e));let t=e.contentDocument;return!!t&&(t.open(),t.write(c),t.close(),setTimeout(()=>{try{e?.contentWindow?.focus(),e?.contentWindow?.print()}catch{}},300),!0)}let m=window.open("","_blank");return!!m&&(m.document.open(),m.document.write(c),m.document.close(),setTimeout(()=>{m.focus(),m.print()},350),!0)}e.s(["downloadContent",0,l,"downloadCsv",0,function(e,t){l(e,t,"text/csv")},"downloadSectionsXls",0,function(e,t,a,d,s){let p=[i(),n(),`<Worksheet ss:Name="${o(t)}">`,"<Table>"];p.push(r([{value:a,style:"title"}])),d.filter(Boolean).forEach(e=>p.push(r([{value:e}]))),s.forEach(e=>{p.push(r([{value:""}])),e.heading&&p.push(r([{value:e.heading,style:"hdr"}])),p.push(r(e.headers.map(e=>({value:e,style:"hdr"})))),e.rows.forEach((e,t)=>{p.push(r(e.map(e=>({value:e,type:"number"==typeof e?"Number":"String",style:t%2?"alt":void 0}))))})}),p.push("</Table>","</Worksheet>","</Workbook>"),l(e,p.join("\r\n"),"application/vnd.ms-excel")},"downloadTable",0,function(e,t,a,d,s){let p;l(t,(p=[i(),n(),`<Worksheet ss:Name="${o(e)}">`,"<Table>"],s&&p.push(r([{value:s,style:"title"}])),p.push(r(a.map(e=>({value:e,style:"hdr"})))),d.forEach((e,t)=>{p.push(r(e.map(e=>({value:e,type:"number"==typeof e?"Number":"String",style:t%2?"alt":void 0}))))}),p.push("</Table>","</Worksheet>","</Workbook>"),p.join("\r\n")),"application/vnd.ms-excel")},"printReportSections",0,p,"printTableReport",0,function(e,t,a,o,r=""){return p(e,t,[{headers:a,rows:o}],r)},"shareText",0,function(e,t){var o;let r=d();r&&"function"==typeof r.shareText?r.shareText(e,t):"u">typeof navigator&&"share"in navigator?navigator.share({title:e,text:t}).catch(()=>{}):(o=t,window.open(`https://wa.me/?text=${encodeURIComponent(o)}`,(0,a.isNativePlatform)()?"_system":"_blank","noopener"))}],56114)},29573,93319,e=>{"use strict";let t=(0,e.i(75254).default)("file-plus-2",[["path",{d:"M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4",key:"1pf5j1"}],["path",{d:"M14 2v4a2 2 0 0 0 2 2h4",key:"tnqrlb"}],["path",{d:"M3 15h6",key:"4e2qda"}],["path",{d:"M6 12v6",key:"1u72j0"}]]);e.s(["FilePlus2",0,t],29573);var a=e.i(56114),o=e.i(91392);let r=["رقم الطلب","العامل","رقم البطاقة","المسمى","نوع الطلب","المرحلة","المتعهد","الإدارة","العمر","تاريخ الميلاد","مكان الميلاد","كود مراقب الزوار","كود مراقب السكن","السرير","الغرفة","سبب الطلب","ملاحظات المراجعة","أنشئ بواسطة","تاريخ الإنشاء","آخر مراجعة","رقم النموذج"];function i(e){let t=[e.bedLabel,e.roomName].filter(Boolean).join(" · ");return[e.id||"",e.workerName||"",e.workerCardNumber||"",e.jobTitle||"",e.typeLabel||(0,o.requestTypeLabel)(e.requestType),e.stageLabel||(0,o.stageLabel)(e.stage),e.contractorName||e.contractor?.name||"",e.contractor?.department||"",e.workerAge??"",e.workerBirthDate?(0,o.formatDate)(e.workerBirthDate):"",e.workerBirthPlace||"",e.employeeCode||"",e.housingCode||"",t,e.roomName||"",e.reason||"",e.reviewNotes||"",e.submittedBy||"",(0,o.formatDateTime)(e.createdAt),e.reviewedAt?(0,o.formatDateTime)(e.reviewedAt):"",e.formNo||""]}let n=["رقم الطلب","نوع الطلب","الساكن","كود الساكن","التفاصيل","الأولوية","الحالة","أنشئ بواسطة","تاريخ الإنشاء","آخر مراجعة","راجع بواسطة","ملاحظات المراجعة"];function d(e){return[e.id||"",e.requestType||"",e.residentName||"",e.employeeCode||"",e.details||"",e.priority||"عادي",e.status||"",e.createdBy||"",(0,o.formatDateTime)(e.createdAt),e.reviewedAt?(0,o.formatDateTime)(e.reviewedAt):"",e.reviewedBy||"",e.reviewNotes||""]}e.s(["exportContractorRequests",0,function(e,t,n){let d=e.map(i),l=[`التصفية: ${n.filter}`,`عدد الطلبات: ${e.length}`,`تاريخ التصدير: ${(0,o.formatDate)((0,o.todayISO)())}`],s=`${n.prefix}-${(0,o.todayISO)()}.${"excel"===t?"xls":"pdf"}`;return"excel"===t?(0,a.downloadTable)("طلبات المتعهدين",s,r,d,n.title):(0,a.printTableReport)(n.title,l,r,d),d.length},"exportHousingRequests",0,function(e,t,r){let i=e.map(d),l=[`التصفية: ${r.filter}`,`عدد الطلبات: ${e.length}`,`تاريخ التصدير: ${(0,o.formatDate)((0,o.todayISO)())}`],s=`${r.prefix}-${(0,o.todayISO)()}.${"excel"===t?"xls":"pdf"}`;return"excel"===t?(0,a.downloadTable)("طلبات السكن",s,n,i,r.title):(0,a.printTableReport)(r.title,l,n,i),i.length}],93319)},78583,e=>{"use strict";let t=(0,e.i(75254).default)("file-text",[["path",{d:"M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z",key:"1rqfz7"}],["path",{d:"M14 2v4a2 2 0 0 0 2 2h4",key:"tnqrlb"}],["path",{d:"M10 9H8",key:"b1mrlr"}],["path",{d:"M16 13H8",key:"t4e002"}],["path",{d:"M16 17H8",key:"z1uh3a"}]]);e.s(["FileText",0,t],78583)},94351,e=>{"use strict";let t=(0,e.i(75254).default)("house",[["path",{d:"M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8",key:"5wwlr5"}],["path",{d:"M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",key:"r6nss1"}]]);e.s(["Home",0,t],94351)},88699,e=>{"use strict";let t=(0,e.i(75254).default)("pencil",[["path",{d:"M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z",key:"1a8usu"}],["path",{d:"m15 5 4 4",key:"1mk7zo"}]]);e.s(["Pencil",0,t],88699)},7233,e=>{"use strict";let t=(0,e.i(75254).default)("plus",[["path",{d:"M5 12h14",key:"1ays0h"}],["path",{d:"M12 5v14",key:"s699le"}]]);e.s(["Plus",0,t],7233)},3281,e=>{"use strict";let t=(0,e.i(75254).default)("printer",[["path",{d:"M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2",key:"143wyd"}],["path",{d:"M6 9V3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v6",key:"1itne7"}],["rect",{x:"6",y:"14",width:"12",height:"8",rx:"1",key:"1ue0tg"}]]);e.s(["Printer",0,t],3281)}]);