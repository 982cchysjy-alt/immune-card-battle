const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const app = express(), server = http.createServer(app), io = new Server(server);
app.use(express.static("public"));
app.get("/health", (_,res)=>res.json({ok:true}));
const DEFS = [
 ["好中球","🟣",8],["マクロファージ","🟠",4],["造血幹細胞","🔵",4],
 ["キラーT細胞","🔴",2],["NK細胞","🟪",2],["細胞","🧫",4],
 ["樹状細胞","🌿",4],["B細胞","🟢",4],["ヘルパーT細胞","🟡",4],
 ["抗菌抗体","Y",4],["抗ウイルス抗体","Y",4],["細菌","🦠",9],["ウイルス","✳️",9]
];
const rooms = new Map();
const id=()=>crypto.randomBytes(8).toString("hex");
const shuffle=a=>{for(let i=a.length-1;i>0;i--){let j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;};
function makeDeck(){let d=[];for(const [name,emoji,n] of DEFS)for(let i=0;i<n;i++)d.push({id:id(),name,emoji});return shuffle(d);}
function roomCode(){let s;do{s=crypto.randomBytes(3).toString("hex").toUpperCase()}while(rooms.has(s));return s;}
function routes(pathogen, memory){
 const ab=pathogen==="細菌"?"抗菌抗体":"抗ウイルス抗体";
 let r=[
  [{name:"好中球",count:1},{name:"END",count:0}],
  [{name:"マクロファージ",count:1},{name:"END",count:0}],
  [{name:"樹状細胞",count:1},{name:"ヘルパーT細胞",count:1},{name:"B細胞",count:1},{name:ab,count:1},{name:"好中球",count:1},{name:"END",count:0}],
  [{name:"樹状細胞",count:1},{name:"ヘルパーT細胞",count:1},{name:"B細胞",count:1},{name:ab,count:1},{name:"マクロファージ",count:1},{name:"END",count:0}],
  [{name:"細胞",count:1},{name:"NK細胞",count:1},{name:"END",count:0}],
  [{name:"細胞",count:1},{name:"樹状細胞",count:1},{name:"ヘルパーT細胞",count:1},{name:"キラーT細胞",count:1},{name:"END",count:0}]
 ];
 if(memory.has(ab)){
  r.push([{name:ab,count:1},{name:"好中球",count:1},{name:"END",count:0}]);
  r.push([{name:ab,count:1},{name:"マクロファージ",count:1},{name:"END",count:0}]);
 }
 return r;
}
function current(r){return r.players[r.turn];}
function need(r){
 if(r.phase==="pathogen")return [{name:"細菌",count:1},{name:"ウイルス",count:1}];
 const out=[];for(const route of r.routes){const x=route[r.step];if(x&&x.name!=="END"&&!out.some(y=>y.name===x.name))out.push(x);}return out;
}
function massQty(name){return ["好中球","樹状細胞","細胞"].includes(name)?2:1;}
function expectedQty(r,name){let q=0;for(const route of r.routes){const x=route[r.step];if(x&&x.name===name)q=Math.max(q,x.count);}return r.mass?q*massQty(name):q;}
function canPlay(r,hand){
 if(r.phase==="pathogen")return hand.some(c=>["細菌","ウイルス"].includes(c.name));
 const opts=need(r);return opts.some(o=>hand.filter(c=>c.name===o.name).length>=expectedQty(r,o.name));
}
function publicState(r,viewer){
 const active=current(r);
 return {code:r.code,host:r.host,players:r.players.map((p,i)=>({id:p.id,name:p.name,count:p.hand.length,connected:!!io.sockets.sockets.get(p.socketId),isTurn:i===r.turn})),
  viewer,turn:r.turn,phase:r.phase,pathogen:r.pathogen,mass:r.mass,massCount:r.massCount,step:r.step,
  needed:need(r).map(o=>({name:o.name,count:expectedQty(r,o.name)})),
  top:r.pile.slice(-8),pileCount:r.pile.length,deckCount:r.deck.length,
  hand:active.id===viewer?active.hand:undefined,started:r.started,finished:r.finished,winner:r.winner,
  log:r.log.slice(-25),waiting:r.players.length<r.max};
}
function emitRoom(r){for(const p of r.players){const s=io.sockets.sockets.get(p.socketId);if(s)s.emit("state",publicState(r,p.id));}}
function say(r,msg){r.log.push(msg);if(r.log.length>80)r.log.shift();}
function advance(r){r.turn=(r.turn+1)%r.players.length;}
function recycle(r){if(!r.deck.length&&r.pile.length>1){const top=r.pile.pop();r.deck=shuffle(r.pile);r.pile=[top];say(r,"捨て札をシャッフルして山札に戻しました。");}}
function drawN(r,p,n,blocked){
 for(let i=0;i<n;i++){recycle(r);if(!r.deck.length)break;p.hand.push(r.deck.pop());}
 say(r,`${p.name}は${n}枚引きました。`);
 if(blocked){r.mass=false;r.massCount=0;say(r,"大量感染が解除され、ここから通常枚数の免疫反応に戻ります。");}
}
function finishIfEmpty(r,p){if(p.hand.length===0){r.finished=true;r.winner=p.name;say(r,`🏆 ${p.name}の勝利！`);return true;}return false;}
function normalizeRoutes(r){
 r.routes=r.routes.filter(route=>route[r.step] && route[r.step].name!=="END");
 if(!r.routes.length){r.phase="pathogen";r.pathogen=null;r.step=0;r.mass=false;r.massCount=0;r.routes=[];say(r,"免疫反応終了。次のプレイヤーが病原体を出します。");}
}
function playCards(r,p,cardIds,substituteName){
 const cards=cardIds.map(cid=>p.hand.find(c=>c.id===cid));
 if(cards.some(c=>!c))throw Error("手札にないカードです。");
 if(r.phase==="pathogen"){
  if(cards.length<1||cards.length>2||cards.some(c=>c.name!==cards[0].name)||!["細菌","ウイルス"].includes(cards[0].name))throw Error("病原体は細菌またはウイルスを1枚、または同じ病原体を2枚出してください。");
  if(cards.length===2)r.mass=true;
  r.massCount=cards.length;r.pathogen=cards[0].name;r.phase="response";r.routes=routes(r.pathogen,r.memory);r.step=0;
  say(r,`${p.name}が${r.pathogen}を${cards.length}枚出しました。${r.mass?"大量感染発生！":""}`);
 }else{
  const validSubstitutes=["好中球","マクロファージ","樹状細胞","ヘルパーT細胞","B細胞","NK細胞","キラーT細胞"];
  const hasWild=cards.some(c=>c.name==="造血幹細胞");
  const name=hasWild?substituteName:cards[0].name;
  if(!name || (hasWild&&!validSubstitutes.includes(name)))throw Error("造血幹細胞で代用する免疫細胞を指定してください。");
  const qty=expectedQty(r,name);
  if(cards.length!==qty||cards.some(c=>c.name!==name&&c.name!=="造血幹細胞")||!need(r).some(o=>o.name===name))throw Error(`次は${need(r).map(o=>o.name+" "+expectedQty(r,o.name)+"枚").join(" / ")}です。`);
  r.routes=r.routes.filter(route=>route[r.step]?.name===name);
  r.step++;r.massCount+=cards.length;
  if(name==="抗菌抗体"||name==="抗ウイルス抗体")r.memory.add(name);
  say(r,`${p.name}が${name}を${cards.length}枚出しました${hasWild?"（造血幹細胞で代用）":""}。`);
  normalizeRoutes(r);
 }
 const ids=new Set(cardIds);p.hand=p.hand.filter(c=>!ids.has(c.id));r.pile.push(...cards);
 finishIfEmpty(r,p);
}
io.on("connection",socket=>{
 socket.on("create",({name,max},cb)=>{
  try{max=Number(max);if(![4,5].includes(max))throw Error("人数は4人または5人です。");
   const code=roomCode(),player={id:id(),name:String(name||"プレイヤー").slice(0,16),hand:[],socketId:socket.id};
   const r={code,host:player.id,players:[player],max,deck:makeDeck(),pile:[],turn:0,phase:"pathogen",pathogen:null,mass:false,massCount:0,step:0,routes:[],memory:new Set(),started:false,finished:false,winner:null,log:[]};
   rooms.set(code,r);socket.join(code);cb({ok:true,code,playerId:player.id});emitRoom(r);
  }catch(e){cb({ok:false,error:e.message});}
 });
 socket.on("join",({code,name},cb)=>{
  try{const r=rooms.get(String(code||"").toUpperCase());if(!r)throw Error("ルームが見つかりません。");
   if(r.started||r.players.length>=r.max)throw Error("このルームは満員、または開始済みです。");
   const p={id:id(),name:String(name||"プレイヤー").slice(0,16),hand:[],socketId:socket.id};r.players.push(p);socket.join(r.code);say(r,`${p.name}が参加しました。`);cb({ok:true,code:r.code,playerId:p.id});emitRoom(r);
  }catch(e){cb({ok:false,error:e.message});}
 });
 socket.on("start",(_,cb)=>{
  const r=[...rooms.values()].find(x=>x.players.some(p=>p.socketId===socket.id));
  try{if(!r)throw Error("ルームに参加していません。");if(r.host!==r.players.find(p=>p.socketId===socket.id).id)throw Error("ホストのみ開始できます。");if(r.players.length!==r.max)throw Error("参加人数がそろっていません。");
   r.started=true;for(const p of r.players)p.hand=r.deck.splice(0,5);r.turn=0;say(r,"ゲーム開始！各プレイヤー5枚。ホスト側から病原体を出します。");cb({ok:true});emitRoom(r);
  }catch(e){cb({ok:false,error:e.message});}
 });
 socket.on("play",({cardIds,substituteName},cb)=>{
  const r=[...rooms.values()].find(x=>x.players.some(p=>p.socketId===socket.id));
  try{if(!r||!r.started||r.finished)throw Error("ゲーム中ではありません。");const p=current(r);if(p.socketId!==socket.id)throw Error("あなたのターンではありません。");
   if(!Array.isArray(cardIds))throw Error("カード指定が不正です。");playCards(r,p,cardIds,substituteName);if(!r.finished)advance(r);cb({ok:true});emitRoom(r);
  }catch(e){cb({ok:false,error:e.message});}
 });
 socket.on("draw",(_,cb)=>{
  const r=[...rooms.values()].find(x=>x.players.some(p=>p.socketId===socket.id));
  try{if(!r||!r.started||r.finished)throw Error("ゲーム中ではありません。");const p=current(r);if(p.socketId!==socket.id)throw Error("あなたのターンではありません。");
   if(canPlay(r,p.hand))throw Error("出せるカードがあります。先にカードを出してください。");
   if(r.mass){const n=Math.max(1,r.massCount);drawN(r,p,n,true);advance(r);}
   else{drawN(r,p,1,false);if(!canPlay(r,p.hand))advance(r);else say(r,"引いたカードをすぐに出すことができます。");}
   cb({ok:true});emitRoom(r);
  }catch(e){cb({ok:false,error:e.message});}
 });
 socket.on("disconnect",()=>{for(const r of rooms.values()){const p=r.players.find(x=>x.socketId===socket.id);if(p){p.socketId=null;say(r,`${p.name}が切断しました。再接続は同じルームコードで再参加する方式ではなく、現在は未対応です。`);emitRoom(r);}}});
});
const PORT=process.env.PORT||3000;server.listen(PORT,()=>console.log(`Immune card game listening on ${PORT}`));
