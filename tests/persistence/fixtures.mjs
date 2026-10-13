// Handwritten contract fixtures. Do not derive expected values from production helpers.
export function fixture({ complete = false, image = '' } = {}) {
  const company = {name:'验收公司（虚构）',address:'测试地址',contact:'测试联系人',phone:'',zalo:'',email:'',partner:'',partnerAddress:''};
  const template = {id:'acceptance-template',name:'独立验收模板',description:'虚构数据',accent:'#194D85',status:'published',version:1,fields:[],sections:['公司抬头','客户与报价信息','产品报价方案','条款与说明','页脚'],paper:'portrait'};
  const quote = {id:'acceptance-quote',number:complete?'QA-PERSIST-001':'',title:'',date:'2026-10-12',customer:'测试客户',customerContact:'',phone:'',currency:'USD',mode:'order',company:structuredClone(company),template:structuredClone(template),schemes:[{id:'acceptance-scheme',name:'',condition:'',trade:'FOB',terms:'测试条款',products:[{id:'acceptance-product',name:complete?'验收产品':'',model:'QA-01',spec:'原始规格',quantity:complete?'1000':'',unit:'瓶',price:complete?'1':'',image,extras:[{id:'product-extra',label:'产品备注',type:'text',value:'不参与计价'}]}],fees:complete?[{id:'acceptance-fee',name:'一次性费用',amount:'100'}]:[],discount:complete?'50':'',extras:[{id:'scheme-extra',label:'方案备注',type:'text',value:'独立方案'}]}],extras:[{id:'quote-extra',label:'整单备注',type:'text',value:'完整保留'}],revision:1,previewRevision:0,updated:'2026-10-12T00:00:00.000Z',demo:false};
  return {version:1,company,templates:[template],quotes:[quote]};
}
