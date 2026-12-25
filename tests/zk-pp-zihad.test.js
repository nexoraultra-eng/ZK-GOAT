"use strict";
const assert = require("assert");
const pp = require("../scripts/cmds/pp.js");
assert.equal(pp.config.name, "pp");
assert.equal(pp.config.author, "Zihad");
assert.ok(pp.config.aliases.includes("pfp"));

function jpeg(w, h) {
  const b = Buffer.alloc(600);
  b[0]=0xff;b[1]=0xd8;b[2]=0xff;b[3]=0xc0;b.writeUInt16BE(17,4);b[6]=8;
  b.writeUInt16BE(h,7);b.writeUInt16BE(w,9);return b;
}
(async () => {
  const replies=[]; const reactions=[];
  const message={reply:async(x)=>{replies.push(x);return{messageID:"m"};},reaction:(e)=>reactions.push(e)};
  const api={getAppState:()=>[{key:"c_user",value:"1"},{key:"xs",value:"x"}],
    getUserInfo:async()=>({}), setMessageReaction:(e)=>reactions.push(e)};
  const usersData={getAvatarUrl:async()=>"https://scontent.xx.fbcdn.net/pic.jpg?stp=dst-jpg_s500x500",
    getName:async()=>"Test User"};
  const fetchImage=async(url)=>({buffer:jpeg(url.includes("s1080")?1080:500,url.includes("s1080")?1080:500),
    finalUrl:url,contentType:"image/jpeg"});
  pp._test.clearCache();
  const sent=await pp._test.run({api,message,event:{messageID:"1",senderID:"123456",mentions:{123456:"x"}},args:[],usersData},{fetchImage});
  assert.equal(sent,1);
  assert.match(replies[0].body,/Test User/);
  assert.match(replies[0].body,/123456/);
  assert.equal(replies[0].attachment.path,"pp_123456.jpg");

  // 32x32 blurry only -> honest fail, no send
  replies.length=0; pp._test.clearCache();
  const sent2=await pp._test.run({api,message,event:{messageID:"2",senderID:"999999"},args:[]},
    {fetchImage:async(url)=>({buffer:jpeg(32,32),finalUrl:url,contentType:"image/jpeg"})});
  assert.equal(sent2,0); assert.equal(replies.length,0);
  console.log("zk-pp-zihad ok");
})().catch(e=>{console.error(e);process.exit(1);});
