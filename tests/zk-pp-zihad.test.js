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
  assert.equal(replies[0].attachment.filename,"pp_123456.jpg");
  assert.ok(require("fs").existsSync(replies[0].attachment.path),"real temp path, not overwritten");

  // 32x32 blurry only -> honest fail, no send
  replies.length=0; pp._test.clearCache();
  const sent2=await pp._test.run({api,message,event:{messageID:"2",senderID:"999999"},args:[]},
    {fetchImage:async(url)=>({buffer:jpeg(32,32),finalUrl:url,contentType:"image/jpeg"})});
  assert.equal(sent2,0); assert.equal(replies.length,0);
  // reply rejects once -> fresh-stream retry succeeds
  pp._test.clearCache(); let calls=0; const seen=[];
  const flaky={reply:async(x)=>{calls++;seen.push(x.attachment);if(calls===1){const e=new Error("upload boom");e.code="ZK_TEST";throw e;}return{messageID:"m2"};},reaction:()=>{}};
  const sent3=await pp._test.run({api,message:flaky,event:{messageID:"3",senderID:"123456",mentions:{123456:"x"}},args:[],usersData},{fetchImage,retryDelayMs:1});
  assert.equal(sent3,1); assert.equal(calls,2); assert.notEqual(seen[0],seen[1]);
  // unverified (may have landed) -> no duplicate retry
  pp._test.clearCache(); calls=0;
  const unver={reply:async()=>{calls++;const e=new Error("unverified");e.code="ZK_ATTACH_UNVERIFIED";throw e;},reaction:()=>{}};
  const sent4=await pp._test.run({api,message:unver,event:{messageID:"4",senderID:"123456",mentions:{123456:"x"}},args:[],usersData},{fetchImage,retryDelayMs:1});
  assert.equal(sent4,0); assert.equal(calls,1);
  // slow reply (pacing+verify) still succeeds under new cap
  pp._test.clearCache();
  const slow={reply:async()=>{await new Promise(r=>setTimeout(r,300));return{messageID:"m5"};},reaction:()=>{}};
  const sent5=await pp._test.run({api,message:slow,event:{messageID:"5",senderID:"123456",mentions:{123456:"x"}},args:[],usersData},{fetchImage,replyMs:5000});
  assert.equal(sent5,1);
  console.log("zk-pp-zihad ok");
})().catch(e=>{console.error(e);process.exit(1);});
