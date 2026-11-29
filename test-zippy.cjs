const test = require('node:test');
const assert = require('node:assert/strict');
const {buildMessage,announce} = require('./zippy-release.cjs');
const repository='example/hollow-crown';
const release={id:45,tag_name:'v4.5',published_at:'2026-12-28T00:00:00Z',body:'Meet Zippy.\n- Press **Z** to summon.',assets:[{name:'Hollow-Crown-4.5-Windows.zip',state:'uploaded',size:164e6}]};
const secret='https://discord.com/api/webhooks/123/fake-token';

test('only stable published releases get announcements with one ZIP and the archive',()=>{
  const message=buildMessage(release,repository);
  assert.equal(message.username,'Zippy');assert.deepEqual(message.allowed_mentions,{parse:[]});
  assert.equal(message.embeds[0].description,release.body);
  assert.match(message.embeds[0].fields[0].value,/releases\/download\/v4\.5\/Hollow-Crown-4\.5-Windows\.zip/);
  assert.match(message.embeds[0].fields[1].value,/github\.com\/example\/hollow-crown\/releases/);
  assert.equal(buildMessage({...release,draft:true},repository),null);
  assert.equal(buildMessage({...release,prerelease:true},repository),null);
  assert.throws(()=>buildMessage({...release,assets:[]},repository),/Attach Hollow-Crown/);
});
test('posts one message and records the Discord response to stop duplicate posts',async()=>{
  const calls=[];
  const replies=[[],{id:38},{id:'99'},{}];
  const options={release,repository,token:'fake-github-token',secret,fetchImpl:async(url,init)=>{
    calls.push({url:String(url),init});return Response.json(replies.shift());
  }};
  assert.equal(await announce(options),'Announced Hollow Crown v4.5.');
  assert.equal(calls.length,4);
  assert.equal(calls[2].url,secret+'?wait=true');
  assert.equal(calls[2].init.headers.authorization,undefined);
  assert.equal(JSON.parse(calls[3].init.body).label,'Zippy posted 99');
  calls.length=0;replies.push([{name:'zippy-announcement.json',label:'Zippy posted 99'}]);
  assert.match(await announce(options),/Already announced/);
  assert.equal(calls.length,1);
});
test('an ambiguous network failure leaves the claim and cannot trigger a duplicate',async()=>{
  const calls=[];
  await assert.rejects(announce({release,repository,token:'fake',secret,fetchImpl:async(url,init)=>{
    calls.push(init.method||'GET');
    if(String(url).includes('discord.com')) throw Error('socket closed');
    return Response.json(calls.length===1?[]:{id:38});
  }}),/Discord did not confirm/);
  assert.deepEqual(calls,['GET','POST','POST']);
});
