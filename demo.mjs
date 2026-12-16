export const spec={version:1,name:"Refund settlement / 退款结算",checks:[
  {id:"Required columns",type:"columns",columns:["refund_id","amount","reason"]},
  {id:"Expected rows",type:"rows",min:3,max:3},
  {id:"Unique refund IDs",type:"unique",column:"refund_id"},
  {id:"Documented reason",type:"nonempty",column:"reason"},
  {id:"Total USD 300",type:"sum",column:"amount",expected:"300.00",tolerance:"0.00"}
]};
export const flawed="refund_id,amount,reason\nRF-101,100.00,Return\nRF-102,80.00,Duplicate charge\nRF-102,120.00,";
export const corrected="refund_id,amount,reason\nRF-101,100.00,Return\nRF-102,80.00,Duplicate charge\nRF-103,120.00,Cancelled order";
