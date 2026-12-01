self.addEventListener("push",event=>{
  let data={};
  try{data=event.data?event.data.json():{};}catch(_e){data={body:event.data?.text?.()||"Atualize o SAPECE"};}
  const title=data.title||"SAPECE";
  const options={
    body:data.body||"Atualize o SAPECE",
    icon:"/logo-sapece.png",
    badge:"/favicon.png",
    tag:data.tag||"sapece-reminder",
    renotify:true,
    data:{url:data.url||"/"}
  };
  event.waitUntil(self.registration.showNotification(title,options));
});
self.addEventListener("notificationclick",event=>{
  event.notification.close();
  const url=new URL(event.notification.data?.url||"/",self.location.origin).href;
  event.waitUntil((async()=>{
    const list=await clients.matchAll({type:"window",includeUncontrolled:true});
    for(const client of list){
      if(client.url.startsWith(self.location.origin)){await client.focus(); if("navigate" in client)await client.navigate(url); return;}
    }
    await clients.openWindow(url);
  })());
});
