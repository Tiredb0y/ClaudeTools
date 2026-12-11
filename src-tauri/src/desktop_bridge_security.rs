//! Windows-only bridge boundary. No authentication material or user configuration is read.
//! Account/logon SID ACLs are not a sandbox against code running as that account.
//! Client ancestry is defense in depth; production never accepts fixture policies.
#![cfg(windows)]
use std::{ffi::c_void,fs::File,io::{self,Write},os::windows::{ffi::OsStrExt,io::{AsRawHandle,FromRawHandle}},path::{Path,PathBuf},ptr,sync::Mutex};
type Handle=*mut c_void;
#[repr(C)] pub struct SecurityAttributes { length:u32,descriptor:Handle,inherit:i32 }
#[repr(C)] struct SidAndAttributes { sid:Handle,attributes:u32 }
#[repr(C)] struct TokenGroups { count:u32,first:SidAndAttributes }
#[repr(C)] struct ProcessEntry { size:u32,usage:u32,pid:u32,heap:usize,module:u32,threads:u32,parent:u32,priority:i32,flags:u32,name:[u16;260] }
#[link(name="kernel32")]
unsafe extern "system" {
 fn GetCurrentProcess()->Handle; fn GetCurrentProcessId()->u32; fn CloseHandle(h:Handle)->i32; fn LocalFree(p:Handle)->Handle;
 fn OpenProcess(access:u32,inherit:i32,pid:u32)->Handle;
 fn GetProcessTimes(h:Handle,created:*mut u64,exit:*mut u64,kernel:*mut u64,user:*mut u64)->i32;
 fn ProcessIdToSessionId(pid:u32,session:*mut u32)->i32;
 fn WaitForSingleObject(h:Handle,millis:u32)->u32;
 fn CreateDirectoryW(path:*const u16,sa:*mut SecurityAttributes)->i32;
 fn CreateFileW(path:*const u16,access:u32,share:u32,sa:*mut SecurityAttributes,disposition:u32,flags:u32,template:Handle)->Handle;
 fn GetFileAttributesW(path:*const u16)->u32;
 fn GetFileInformationByHandleEx(h:Handle,class:u32,info:Handle,size:u32)->i32;
 fn SetFileInformationByHandle(h:Handle,class:u32,info:Handle,size:u32)->i32;
 fn GetNamedPipeClientProcessId(pipe:Handle,pid:*mut u32)->i32;
 fn GetNamedPipeServerProcessId(pipe:Handle,pid:*mut u32)->i32;
 fn GetNamedPipeServerSessionId(pipe:Handle,session:*mut u32)->i32;
 fn GetNamedPipeClientSessionId(pipe:Handle,session:*mut u32)->i32;
 fn GetPackageFamilyName(process:Handle,length:*mut u32,family:*mut u16)->i32;
 fn QueryFullProcessImageNameW(process:Handle,flags:u32,name:*mut u16,length:*mut u32)->i32;
 fn CreateToolhelp32Snapshot(flags:u32,pid:u32)->Handle;
 fn Process32FirstW(snapshot:Handle,entry:*mut ProcessEntry)->i32;
 fn Process32NextW(snapshot:Handle,entry:*mut ProcessEntry)->i32;
}
#[link(name="advapi32")]
unsafe extern "system" {
 fn OpenProcessToken(process:Handle,access:u32,token:*mut Handle)->i32;
 fn GetTokenInformation(token:Handle,class:u32,info:Handle,length:u32,needed:*mut u32)->i32;
 fn ConvertSidToStringSidW(sid:Handle,text:*mut *mut u16)->i32;
 fn ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl:*const u16,revision:u32,sd:*mut Handle,size:*mut u32)->i32;
 fn ConvertSecurityDescriptorToStringSecurityDescriptorW(sd:Handle,revision:u32,information:u32,text:*mut *mut u16,length:*mut u32)->i32;
 fn GetSecurityInfo(h:Handle,kind:u32,information:u32,owner:*mut Handle,group:*mut Handle,dacl:*mut Handle,sacl:*mut Handle,sd:*mut Handle)->u32;
}
fn denied(s:&str)->io::Error {io::Error::new(io::ErrorKind::PermissionDenied,s)}
fn wide(p:&Path)->io::Result<Vec<u16>> {let v:Vec<u16>=p.as_os_str().encode_wide().collect();if v.contains(&0){return Err(denied("Embedded NUL in bridge path"));}Ok(v.into_iter().chain(Some(0)).collect())}
struct Owned(Handle);
impl Owned {unsafe fn new(h:Handle)->io::Result<Self>{if h.is_null() || h as isize == -1 {Err(io::Error::last_os_error())}else{Ok(Self(h))}}}
impl Drop for Owned {fn drop(&mut self){unsafe{CloseHandle(self.0);}}}
// Owned handles stay inside their operation. Stored registrations use std::fs::File.
struct Local(Handle);
impl Drop for Local {fn drop(&mut self){unsafe{LocalFree(self.0);}}}
unsafe fn utf16(p:*const u16)->String {unsafe{let mut n=0;while *p.add(n)!=0{n+=1;}String::from_utf16_lossy(std::slice::from_raw_parts(p,n))}}
unsafe fn sid_text(sid:Handle)->io::Result<String> {unsafe{let mut p=ptr::null_mut();if ConvertSidToStringSidW(sid,&mut p)==0{return Err(io::Error::last_os_error());}let _local=Local(p.cast());Ok(utf16(p))}}
fn token_info(token:Handle,class:u32)->io::Result<Vec<usize>> {unsafe{let mut n=0;GetTokenInformation(token,class,ptr::null_mut(),0,&mut n);if n==0{return Err(io::Error::last_os_error());}let mut v=vec![0usize;(n as usize).div_ceil(std::mem::size_of::<usize>())];if GetTokenInformation(token,class,v.as_mut_ptr().cast(),n,&mut n)==0{return Err(io::Error::last_os_error());}Ok(v)}}
#[derive(Clone,Debug,PartialEq,Eq)]
pub struct Identity {pub user:String,pub logon:String,pub session:u32,pub pid:u32,pub created:u64}
impl Identity {
 pub fn current()->io::Result<Self>{unsafe{Self::from_process(GetCurrentProcess(),GetCurrentProcessId())}}
 fn from_process(process:Handle,pid:u32)->io::Result<Self>{unsafe{
  let mut token=ptr::null_mut();if OpenProcessToken(process,8,&mut token)==0{return Err(io::Error::last_os_error());}let token=Owned::new(token)?;
  let user=token_info(token.0,1)?;let user=sid_text(*(user.as_ptr() as *const Handle))?;
  let groups=token_info(token.0,2)?;let groups=&*(groups.as_ptr() as *const TokenGroups);
  let items=std::slice::from_raw_parts(&groups.first as *const SidAndAttributes,groups.count as usize);
  let group=items.iter().find(|s|s.attributes&0xc0000000==0xc0000000 && s.attributes&0x14==4).ok_or_else(||denied("No enabled Windows logon SID"))?;
  let logon=sid_text(group.sid)?;let mut session=0;if ProcessIdToSessionId(pid,&mut session)==0{return Err(io::Error::last_os_error());}
  let(mut created,mut exit,mut kernel,mut usertime)=(0,0,0,0);if GetProcessTimes(process,&mut created,&mut exit,&mut kernel,&mut usertime)==0{return Err(io::Error::last_os_error());}
  Ok(Self{user,logon,session,pid,created})
 }}
 fn same_logon(&self,other:&Self)->bool {self.user==other.user && self.logon==other.logon && self.session==other.session}
 pub fn logon_component(&self)->String {format!("session-{}-{}",self.session,self.logon)}
 fn descriptor(&self,dir:bool,account_scope:bool)->String {
  let sid=if account_scope{&self.user}else{&self.logon};
  // An OWNER RIGHTS ACE removes the owner's implicit WRITE_DAC outside this logon.
  format!("O:{}D:P(A;{};FA;;;{})(A;;RC;;;OW)",self.user,if dir{"OICI"}else{""},sid)
 }
 pub fn with_pipe_attributes<T>(&self,op:impl FnOnce(*mut c_void)->io::Result<T>)->io::Result<T> {
  with_descriptor(&self.descriptor(false,false),|a|op((a as *mut SecurityAttributes).cast()))
 }
}
pub fn process_identity(pid:u32)->io::Result<Identity>{unsafe{let handle=Owned::new(OpenProcess(0x101000,0,pid))?;let identity=Identity::from_process(handle.0,pid)?;if WaitForSingleObject(handle.0,0)!=258{return Err(denied("Peer process exited"));}Ok(identity)}}
/// Verify the OS-reported server on this already-open client handle, before sending JSON.
pub fn verify_pipe_server(pipe:Handle,pid:u32,created:u64,session:u32,logon:&str)->io::Result<Identity>{unsafe{
 let(mut actual_pid,mut actual_session)=(0,0);if GetNamedPipeServerProcessId(pipe,&mut actual_pid)==0 || GetNamedPipeServerSessionId(pipe,&mut actual_session)==0{return Err(io::Error::last_os_error());}
 if actual_pid!=pid || actual_session!=session{return Err(denied("Pipe server PID/session mismatch"));}let peer=process_identity(actual_pid)?;let current=Identity::current()?;
 if peer.created!=created || peer.session!=session || peer.logon!=logon || !current.same_logon(&peer){return Err(denied("Pipe server creation/account/logon mismatch"));}Ok(peer)
}}
fn with_descriptor<T>(sddl:&str,op:impl FnOnce(&mut SecurityAttributes)->io::Result<T>)->io::Result<T>{unsafe{
 let s:Vec<u16>=sddl.encode_utf16().chain(Some(0)).collect();let mut sd=ptr::null_mut();
 if ConvertStringSecurityDescriptorToSecurityDescriptorW(s.as_ptr(),1,&mut sd,ptr::null_mut())==0{return Err(io::Error::last_os_error());}
 let _local=Local(sd);let mut a=SecurityAttributes{length:std::mem::size_of::<SecurityAttributes>() as u32,descriptor:sd,inherit:0};op(&mut a)
}}
unsafe fn descriptor_text(sd:Handle)->io::Result<String>{unsafe{let mut p=ptr::null_mut();if ConvertSecurityDescriptorToStringSecurityDescriptorW(sd,1,5,&mut p,ptr::null_mut())==0{return Err(io::Error::last_os_error());}let _local=Local(p.cast());Ok(utf16(p))}}
fn verify_acl(handle:Handle,expected:&str)->io::Result<()> {unsafe{
 let mut actual=ptr::null_mut();let rc=GetSecurityInfo(handle,1,5,ptr::null_mut(),ptr::null_mut(),ptr::null_mut(),ptr::null_mut(),&mut actual);
 if rc!=0{return Err(io::Error::from_raw_os_error(rc as i32));}let _local=Local(actual);let actual=descriptor_text(actual)?;
 with_descriptor(expected,|a| {let expected=descriptor_text(a.descriptor)?;if actual!=expected{return Err(denied("Existing bridge directory has an unexpected owner or DACL; refusing to repair it silently"));}Ok(())})
}}
fn private_directory(path:&Path,identity:&Identity,account_scope:bool)->io::Result<File>{
 let p=wide(path)?;let descriptor=identity.descriptor(true,account_scope);
 with_descriptor(&descriptor,|a|unsafe{
  if CreateDirectoryW(p.as_ptr(),a)==0 {let e=io::Error::last_os_error();if e.raw_os_error()!=Some(183){return Err(e);}}
  let flags=GetFileAttributesW(p.as_ptr());if flags==u32::MAX || flags&0x400!=0 || flags&0x10==0{return Err(denied("Discovery directory is a reparse point or not a directory"));}
  let handle=Owned::new(CreateFileW(p.as_ptr(),0x20080,3,ptr::null_mut(),3,0x02200000,ptr::null_mut()))?;
  verify_directory_handle(handle.0)?;verify_acl(handle.0,&descriptor)?;
  let file=File::from_raw_handle(handle.0);std::mem::forget(handle);Ok(file)
 })
}
fn verify_directory_handle(handle:Handle)->io::Result<()> {unsafe{let mut tags=[0u32;2];if GetFileInformationByHandleEx(handle,9,tags.as_mut_ptr().cast(),8)==0{return Err(io::Error::last_os_error());}if tags[0]&0x400!=0 || tags[0]&0x10==0{return Err(denied("Discovery directory handle is a reparse point or not a directory"));}Ok(())}}
fn verify_regular_handle(handle:Handle)->io::Result<()> {unsafe{let mut tags=[0u32;2];if GetFileInformationByHandleEx(handle,9,tags.as_mut_ptr().cast(),8)==0{return Err(io::Error::last_os_error());}if tags[0]&0x410!=0{return Err(denied("Bridge store handle is a reparse point or directory"));}Ok(())}}
fn container_directory(path:&Path,identity:&Identity)->io::Result<File>{
 if !path.exists(){return private_directory(path,identity,true);}
 let p=wide(path)?;unsafe{let h=Owned::new(CreateFileW(p.as_ptr(),0x20080,3,ptr::null_mut(),3,0x02200000,ptr::null_mut()))?;verify_directory_handle(h.0)?;let mut sd=ptr::null_mut();let rc=GetSecurityInfo(h.0,1,1,ptr::null_mut(),ptr::null_mut(),ptr::null_mut(),ptr::null_mut(),&mut sd);if rc!=0{return Err(io::Error::from_raw_os_error(rc as i32));}let _local=Local(sd);let actual=descriptor_text(sd)?;if actual!=format!("O:{}",identity.user){return Err(denied("Unexpected owner on application discovery container"));}let file=File::from_raw_handle(h.0);std::mem::forget(h);Ok(file)}
}
/// Account-private durable storage plus an exclusive OS lease. The logon-specific IPC
/// endpoint must not allow a second bridge to open the same conversation store.
pub struct StoreLease {_container:File,_directory:File,_lock:File}
pub fn prepare_store(database:&Path,identity:&Identity)->io::Result<StoreLease>{
 let directory=database.parent().ok_or_else(||denied("Bridge store parent missing"))?;
 let container=container_directory(directory.parent().ok_or_else(||denied("Bridge store container missing"))?,identity)?;
 let private=private_directory(directory,identity,true)?;
 let lock_path=wide(&directory.join(".bridge-owner.lock"))?;
 let lock=with_descriptor(&identity.descriptor(false,true),|a|unsafe{
  let h=Owned::new(CreateFileW(lock_path.as_ptr(),0xc0000000,0,a,4,0x00200080,ptr::null_mut()))?;
  verify_regular_handle(h.0)?;verify_acl(h.0,&identity.descriptor(false,true))?;let file=File::from_raw_handle(h.0);std::mem::forget(h);Ok(file)
 })?;
 let path=wide(database)?;
 let file=with_descriptor(&identity.descriptor(false,true),|a|unsafe{
  let h=CreateFileW(path.as_ptr(),0xc0000000,3,a,1,0x00200080,ptr::null_mut());
  let h=if h as isize == -1 && io::Error::last_os_error().raw_os_error()==Some(80) {CreateFileW(path.as_ptr(),0x20080,3,ptr::null_mut(),3,0x00200080,ptr::null_mut())}else{h};
  let h=Owned::new(h)?;verify_regular_handle(h.0)?;verify_acl(h.0,&identity.descriptor(false,true))?;let file=File::from_raw_handle(h.0);std::mem::forget(h);Ok(file)
 })?;
 drop(file);Ok(StoreLease{_container:container,_directory:private,_lock:lock})
}
/// Point-in-time sidecar checks before SQLite opens. Same-account code is not sandboxed.
pub fn verify_store_sidecars(database:&Path,identity:&Identity)->io::Result<()> {
 for suffix in ["-wal","-shm","-journal"] {
  let path=std::path::PathBuf::from(format!("{}{suffix}",database.display()));
  match std::fs::symlink_metadata(&path) {
   Ok(_)=>{let p=wide(&path)?;unsafe{let h=Owned::new(CreateFileW(p.as_ptr(),0x20080,7,ptr::null_mut(),3,0x00200080,ptr::null_mut()))?;verify_regular_handle(h.0)?;
    if verify_acl(h.0,&identity.descriptor(false,true)).is_err() && verify_acl(h.0,&format!("O:{}D:AI(A;ID;FA;;;{})",identity.user,identity.user)).is_err(){verify_acl(h.0,&format!("O:{}D:(A;ID;FA;;;{})",identity.user,identity.user))?;}
   }},
   Err(e) if e.kind()==io::ErrorKind::NotFound=>{},Err(e)=>return Err(e),
  }
 }Ok(())
}
pub struct Registration {file:File,_directories:Vec<File>,pub path:PathBuf}
impl Drop for Registration {fn drop(&mut self){unsafe{let mut delete=1i32;let _=SetFileInformationByHandle(self.file.as_raw_handle().cast(),4,(&mut delete as *mut i32).cast(),4);}}}
pub fn publish(base:&Path,file_name:&str,body:&[u8],identity:&Identity)->io::Result<Registration>{
 if file_name.contains(['\\','/']) || !file_name.ends_with(".json") || body.len()>2048{return Err(denied("Invalid discovery publication"));}
 // The existing account's Known Folder is trusted; every new endpoint component is explicit.
 // Holding directory handles without FILE_SHARE_DELETE prevents their replacement while live.
 let container=container_directory(base.parent().ok_or_else(||denied("Discovery container missing"))?,identity)?;
 let root=private_directory(base,identity,true)?;
 let logon_dir=base.join(identity.logon_component());let session=private_directory(&logon_dir,identity,false)?;
 let path=logon_dir.join(file_name);let p=wide(&path)?;
 let mut file=with_descriptor(&identity.descriptor(false,false),|a|unsafe{
  let h=Owned::new(CreateFileW(p.as_ptr(),0xc0010000,1,a,1,0x00200080,ptr::null_mut()))?;
  let file=File::from_raw_handle(h.0);std::mem::forget(h);Ok(file)
 })?;
 // CREATE_NEW has already established the restrictive ACL. Incomplete bounded JSON is ignored.
 if let Err(e)=file.write_all(body).and_then(|_|file.sync_all()) {unsafe{let mut delete=1i32;let _=SetFileInformationByHandle(file.as_raw_handle().cast(),4,(&mut delete as *mut i32).cast(),4);}return Err(e);}
 Ok(Registration{file,_directories:vec![container,root,session],path})
}
struct Peer {handle:Owned,identity:Identity}
// The handle is owned, queried/closed only; the mutex serializes access.
unsafe impl Send for Peer {}
pub struct ClientPolicy {identity:Identity,pinned:Mutex<Option<Peer>>,#[cfg(test)] fixture_root:Option<Identity>}
impl ClientPolicy {
 pub fn new(identity:Identity)->Self{Self{identity,pinned:Mutex::new(None),#[cfg(test)] fixture_root:None}}
 #[cfg(test)] pub fn fixture(identity:Identity)->Self {Self{fixture_root:Some(identity.clone()),..Self::new(identity)}}
 pub fn authorize(&self,pipe:*mut c_void)->io::Result<Identity>{unsafe{
  let(mut pid,mut session)=(0,0);if GetNamedPipeClientProcessId(pipe,&mut pid)==0 || GetNamedPipeClientSessionId(pipe,&mut session)==0{return Err(io::Error::last_os_error());}
  if session!=self.identity.session{return Err(denied("Bridge client Windows session mismatch"));}
  self.authorize_pid(pid)
 }}
 pub fn authorize_pid(&self,pid:u32)->io::Result<Identity>{unsafe{
  let h=Owned::new(OpenProcess(0x101000,0,pid))?;let client=Identity::from_process(h.0,pid)?;
  if !self.identity.same_logon(&client) || WaitForSingleObject(h.0,0)!=258{return Err(denied("Bridge client account/logon mismatch or exited process"));}
  let parents=parents()?;let mut current=client.clone();let mut handle=h;let mut desktop=None;
  for _ in 0..16 {
   #[cfg(test)] if self.fixture_root.as_ref().is_some_and(|root|root==&current){return Ok(client);}
   if official_desktop(handle.0)? {desktop=Some(Peer{handle,identity:current.clone()});}
   let Some(parent)=parents.iter().find(|(p,_)|*p==current.pid).map(|(_,p)|*p) else{break};
   if parent==0 || parent==current.pid{break;}
   let next=match Owned::new(OpenProcess(0x101000,0,parent)){Ok(h)=>h,Err(_)=>break};
   let next_identity=match Identity::from_process(next.0,parent){Ok(i)=>i,Err(_)=>break};
   if !self.identity.same_logon(&next_identity) || next_identity.created>current.created || WaitForSingleObject(next.0,0)!=258 {break;}
   current=next_identity;handle=next;
  }
  let peer=desktop.ok_or_else(||denied("Client is not a descendant of the official packaged Claude Desktop"))?;
  let mut pinned=self.pinned.lock().map_err(|_|denied("Desktop instance lock unavailable"))?;
  if let Some(previous)=pinned.as_ref(){
   if WaitForSingleObject(previous.handle.0,0)==258 && previous.identity!=peer.identity {return Err(denied("Bridge is bound to a different live Claude Desktop instance"));}
  }
  *pinned=Some(peer);Ok(client)
 }}
}
fn parents()->io::Result<Vec<(u32,u32)>>{unsafe{
 let h=Owned::new(CreateToolhelp32Snapshot(2,0))?;let mut e:ProcessEntry=std::mem::zeroed();e.size=std::mem::size_of::<ProcessEntry>() as u32;let mut found=Process32FirstW(h.0,&mut e);let mut result=Vec::new();
 while found!=0 {result.push((e.pid,e.parent));found=Process32NextW(h.0,&mut e);}Ok(result)
}}
fn official_desktop(process:Handle)->io::Result<bool>{unsafe{
 let mut n=0;let rc=GetPackageFamilyName(process,&mut n,ptr::null_mut());if rc==15700{return Ok(false);}if rc!=122 || n==0{return Err(io::Error::from_raw_os_error(rc));}
 let mut family=vec![0u16;n as usize];let rc=GetPackageFamilyName(process,&mut n,family.as_mut_ptr());if rc!=0{return Err(io::Error::from_raw_os_error(rc));}
 if utf16(family.as_ptr())!="Claude_pzs8sxrjxfjjc" {return Ok(false);}
 let mut image=vec![0u16;32768];let mut len=image.len() as u32;if QueryFullProcessImageNameW(process,0,image.as_mut_ptr(),&mut len)==0{return Err(io::Error::last_os_error());}
 let image=String::from_utf16_lossy(&image[..len as usize]);Ok(Path::new(&image).file_name().is_some_and(|n|n.eq_ignore_ascii_case("Claude.exe")))
}}

#[cfg(test)]
pub fn assert_private_store_sidecar(path:&Path){tests::assert_private_store_sidecar(path)}
#[cfg(test)]
mod tests {
 use super::*;
 #[link(name="advapi32")]unsafe extern "system" {
  fn DuplicateToken(token:Handle,level:u32,result:*mut Handle)->i32;
  fn CreateRestrictedToken(token:Handle,flags:u32,disable_count:u32,disable:*const SidAndAttributes,delete_count:u32,delete:Handle,restrict_count:u32,restrict:*const SidAndAttributes,result:*mut Handle)->i32;
  fn ConvertStringSidToSidW(s:*const u16,result:*mut Handle)->i32;
  fn SetThreadToken(thread:*mut Handle,token:Handle)->i32;fn RevertToSelf()->i32;
 }
 #[link(name="kernel32")]unsafe extern "system" {fn CreateNamedPipeW(name:*const u16,open:u32,mode:u32,max:u32,out_size:u32,in_size:u32,timeout:u32,sa:*mut c_void)->Handle;}
 struct Revert;impl Drop for Revert{fn drop(&mut self){unsafe{assert_ne!(RevertToSelf(),0);}}}
 fn restricted<T>(f:impl FnOnce()->T)->T{unsafe{
  let mut t=ptr::null_mut();assert_ne!(OpenProcessToken(GetCurrentProcess(),14,&mut t),0,"{}",io::Error::last_os_error());let t=Owned::new(t).unwrap();
  let world:Vec<u16>="S-1-1-0".encode_utf16().chain(Some(0)).collect();let mut sid=ptr::null_mut();assert_ne!(ConvertStringSidToSidW(world.as_ptr(),&mut sid),0);let _sid=Local(sid);
  let entry=SidAndAttributes{sid,attributes:0};let mut token=ptr::null_mut();assert_ne!(CreateRestrictedToken(t.0,1,0,ptr::null(),0,ptr::null_mut(),1,&entry,&mut token),0,"{}",io::Error::last_os_error());let token=Owned::new(token).unwrap();
  let mut duplicate=ptr::null_mut();assert_ne!(DuplicateToken(token.0,2,&mut duplicate),0,"{}",io::Error::last_os_error());let duplicate=Owned::new(duplicate).unwrap();
  assert_ne!(SetThreadToken(ptr::null_mut(),duplicate.0),0,"{}",io::Error::last_os_error());let revert=Revert;let value=f();drop(revert);value
 }}
 pub fn assert_private_store_sidecar(path:&Path){
  let id=Identity::current().unwrap();let p=wide(path).unwrap();let handle=unsafe{Owned::new(CreateFileW(p.as_ptr(),0x20080,7,ptr::null_mut(),3,0x00200080,ptr::null_mut()))}.unwrap();verify_regular_handle(handle.0).unwrap();
  let mut sd=ptr::null_mut();let rc=unsafe{GetSecurityInfo(handle.0,1,5,ptr::null_mut(),ptr::null_mut(),ptr::null_mut(),ptr::null_mut(),&mut sd)};assert_eq!(rc,0);let _sd=Local(sd);let actual=unsafe{descriptor_text(sd)}.unwrap();
  let expected=[id.descriptor(false,true),format!("O:{}D:AI(A;ID;FA;;;{})",id.user,id.user),format!("O:{}D:(A;ID;FA;;;{})",id.user,id.user)];assert!(expected.iter().any(|s|with_descriptor(s,|a|unsafe{Ok(descriptor_text(a.descriptor)?==actual)}).unwrap()),"Unexpected sidecar ACL: {actual}");
  println!("private SQLite file {}: {}",path.file_name().unwrap().to_string_lossy(),actual);
  restricted(||{assert_eq!(std::fs::read(path).unwrap_err().raw_os_error(),Some(5));assert_eq!(std::fs::OpenOptions::new().write(true).open(path).unwrap_err().raw_os_error(),Some(5));});
 }
 fn temp()->PathBuf{std::env::temp_dir().join(format!("cloudtools-security-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()))}
 #[test] fn private_discovery_is_secure_at_creation_and_removed_by_owned_handle(){
  let id=Identity::current().unwrap();let base=temp();let r=publish(&base,"fixture.json",b"{\"schema\":2}",&id).unwrap();assert_eq!(std::fs::read(&r.path).unwrap(),b"{\"schema\":2}");
  verify_acl(r.file.as_raw_handle().cast(),&id.descriptor(false,false)).unwrap();let path=r.path.clone();drop(r);assert!(!path.exists());std::fs::remove_dir_all(base).unwrap();
 }
 #[test] fn restricted_token_cannot_read_or_modify_discovery(){
  let id=Identity::current().unwrap();let base=temp();let r=publish(&base,"fixture.json",b"not a secret",&id).unwrap();
  restricted(|| {assert_eq!(std::fs::read(&r.path).unwrap_err().raw_os_error(),Some(5));assert_eq!(std::fs::write(&r.path,b"attack").unwrap_err().raw_os_error(),Some(5));});
  assert_eq!(std::fs::read(&r.path).unwrap(),b"not a secret");drop(r);std::fs::remove_dir_all(base).unwrap();
 }
 #[test] fn existing_insecure_directory_is_rejected_without_repair(){
  let id=Identity::current().unwrap();let base=temp();std::fs::create_dir(&base).unwrap();assert!(publish(&base,"fixture.json",b"{}",&id).is_err());std::fs::remove_dir_all(base).unwrap();
 }
 #[test] fn unrelated_same_logon_process_is_not_an_authorized_desktop(){
  let id=Identity::current().unwrap();assert!(ClientPolicy::new(id.clone()).authorize_pid(id.pid).is_err());
 }
 #[test] fn restricted_token_cannot_open_named_pipe(){
  let id=Identity::current().unwrap();let name=PathBuf::from(format!(r"\\.\pipe\CloudTools.SecurityFixture.{}.{}",id.pid,id.created));let w=wide(&name).unwrap();
  let pipe=id.with_pipe_attributes(|a|unsafe{Owned::new(CreateNamedPipeW(w.as_ptr(),0x80003,8,1,4096,4096,0,a))}).unwrap();
  restricted(||{let h=unsafe{CreateFileW(w.as_ptr(),0xc0000000,0,ptr::null_mut(),3,0,ptr::null_mut())};assert_eq!(h as isize,-1);assert_eq!(io::Error::last_os_error().raw_os_error(),Some(5));});
  let client=unsafe{Owned::new(CreateFileW(w.as_ptr(),0xc0000000,0,ptr::null_mut(),3,0,ptr::null_mut()))}.unwrap();
  assert!(ClientPolicy::new(id).authorize(pipe.0).is_err());drop(client);drop(pipe);
 }
 #[test] fn same_store_cannot_be_opened_by_competing_bridge_and_restart_recovers(){
  let id=Identity::current().unwrap();let base=temp();let db=base.join("messages.sqlite3");let lease=prepare_store(&db,&id).unwrap();assert!(prepare_store(&db,&id).is_err());drop(lease);let lease=prepare_store(&db,&id).unwrap();assert!(std::fs::read(&db).unwrap().is_empty());drop(lease);std::fs::remove_dir_all(base).unwrap();
 }
 #[test] fn restricted_token_cannot_read_durable_store(){
  let id=Identity::current().unwrap();let base=temp();let db=base.join("messages.sqlite3");let lease=prepare_store(&db,&id).unwrap();restricted(||assert_eq!(std::fs::read(&db).unwrap_err().raw_os_error(),Some(5)));drop(lease);std::fs::remove_dir_all(base).unwrap();
 }
 #[test] fn database_reparse_point_is_rejected_without_target_mutation(){
  let id=Identity::current().unwrap();let base=temp();let db=base.join("messages.sqlite3");let lease=prepare_store(&db,&id).unwrap();drop(lease);std::fs::remove_file(&db).unwrap();let target=base.join("untouched.bin");std::fs::write(&target,b"original").unwrap();std::os::windows::fs::symlink_file(&target,&db).unwrap();assert!(prepare_store(&db,&id).is_err());assert_eq!(std::fs::read(&target).unwrap(),b"original");std::fs::remove_file(&db).unwrap();std::fs::remove_dir_all(base).unwrap();
 }
 #[test] fn lock_reparse_point_is_rejected_without_deleting_existing_link(){
  let id=Identity::current().unwrap();let base=temp();let db=base.join("messages.sqlite3");let lease=prepare_store(&db,&id).unwrap();drop(lease);let lock=base.join(".bridge-owner.lock");std::fs::remove_file(&lock).unwrap();let target=base.join("untouched.bin");std::fs::write(&target,b"original").unwrap();std::os::windows::fs::symlink_file(&target,&lock).unwrap();assert!(prepare_store(&db,&id).is_err());assert!(std::fs::symlink_metadata(&lock).unwrap().file_type().is_symlink());assert_eq!(std::fs::read(&target).unwrap(),b"original");std::fs::remove_file(&lock).unwrap();std::fs::remove_dir_all(base).unwrap();
 }
 #[test] fn holding_registration_prevents_discovery_overwrite(){
  let id=Identity::current().unwrap();let base=temp();let r=publish(&base,"fixture.json",b"original",&id).unwrap();assert!(std::fs::write(&r.path,b"overwrite").is_err());assert!(std::fs::remove_file(&r.path).is_err());drop(r);std::fs::remove_dir_all(base).unwrap();
 }
}
