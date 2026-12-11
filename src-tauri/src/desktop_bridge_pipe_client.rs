//! Bounded Windows IPC client used only by the three-tool extension. No shell or inference.
#![windows_subsystem = "windows"]
#[allow(dead_code)]
mod desktop_bridge_security;
use desktop_bridge_security::{Identity, process_identity, verify_pipe_server};
use std::{ffi::c_void, fs::File, io::{self, Read, Write, BufRead, BufReader}, os::windows::{ffi::OsStrExt,io::{FromRawHandle,AsRawHandle}},path::Path,ptr};
#[repr(C)]struct Guid(u32,u16,u16,[u8;8]);
#[link(name="shell32")]unsafe extern "system"{fn SHGetKnownFolderPath(id:*const Guid,flags:u32,token:*mut c_void,path:*mut *mut u16)->i32;}
#[link(name="ole32")]unsafe extern "system"{fn CoTaskMemFree(p:*mut c_void);}
#[link(name="kernel32")]unsafe extern "system"{fn CreateFileW(path:*const u16,access:u32,share:u32,attributes:*mut c_void,disposition:u32,flags:u32,template:*mut c_void)->*mut c_void;}
fn invalid()->io::Error{io::Error::new(io::ErrorKind::PermissionDenied,"Bridge peer verification or bounded exchange failed")}
fn quote(text:&str)->String{let mut out=String::from("\"");for c in text.chars(){match c{'"'=>out.push_str("\\\""),'\\'=>out.push_str("\\\\"),c if c<' '=>out.push_str(&format!("\\u{:04x}",c as u32)),c=>out.push(c)}}out.push('"');out}
fn local_app_data()->io::Result<String>{unsafe{let id=Guid(0xf1b32785,0x6fba,0x4fcf,[0x9d,0x55,0x7b,0x8e,0x7f,0x15,0x70,0x91]);let mut p=ptr::null_mut();if SHGetKnownFolderPath(&id,0,ptr::null_mut(),&mut p)!=0 || p.is_null(){return Err(invalid());}let mut n=0;while *p.add(n)!=0{n+=1;}let value=String::from_utf16_lossy(std::slice::from_raw_parts(p,n));CoTaskMemFree(p.cast());Ok(value)}}
fn metadata(identity:&Identity,local:Option<String>)->String{format!("{{\"pid\":{},\"created\":\"{}\",\"sessionId\":{},\"logonSid\":{},\"userSid\":{}{}}}",identity.pid,identity.created,identity.session,quote(&identity.logon),quote(&identity.user),local.map(|p|format!(",\"localAppData\":{}",quote(&p))).unwrap_or_default())}
fn valid_uuid(s:&str)->bool{s.len()==36 && s.bytes().enumerate().all(|(i,b)|if [8,13,18,23].contains(&i){b==b'-'}else{b.is_ascii_hexdigit()})}
fn run()->io::Result<()> {
 let args:Vec<String>=std::env::args().skip(1).collect();
 if args.len()==1 && args[0]=="context"{println!("{}",metadata(&Identity::current()?,Some(local_app_data()?)));return Ok(());}
 if args.len()==2 && args[0]=="metadata"{let pid=args[1].parse().map_err(|_|invalid())?;println!("{}",metadata(&process_identity(pid)?,None));return Ok(());}
 if args.len()!=6 || args[0]!="exchange"{return Err(invalid());}
 let suffix=args[1].strip_prefix(r"\\.\pipe\CloudTools.PiDesktop.v2.").ok_or_else(invalid)?;let ids:Vec<&str>=suffix.split('.').collect();if ids.len()!=2 || !ids.iter().all(|s|valid_uuid(s)){return Err(invalid());}
 let pid:u32=args[2].parse().map_err(|_|invalid())?;let created:u64=args[3].parse().map_err(|_|invalid())?;let session:u32=args[4].parse().map_err(|_|invalid())?;
 let mut input=Vec::new();io::stdin().take(512*1024+1).read_to_end(&mut input)?;if input.is_empty() || input.len()>512*1024 || input.last()!=Some(&b'\n'){return Err(invalid());}
 let path:Vec<u16>=Path::new(&args[1]).as_os_str().encode_wide().chain(Some(0)).collect();let mut attempts=0;
 let mut pipe=loop{let handle=unsafe{CreateFileW(path.as_ptr(),0xc0000000,0,ptr::null_mut(),3,0x00110000,ptr::null_mut())};if handle as isize != -1{break unsafe{File::from_raw_handle(handle)};}let error=io::Error::last_os_error();if error.raw_os_error()!=Some(231) || attempts>=5{return Err(error);}attempts+=1;std::thread::sleep(std::time::Duration::from_millis(40));};
 // SECURITY_IDENTIFICATION prevents an unexpected pipe server from impersonating this client.
 verify_pipe_server(pipe.as_raw_handle().cast(),pid,created,session,&args[5])?;
 pipe.write_all(&input)?;let mut output=Vec::new();BufReader::new(pipe.take(8*1024*1024+1)).read_until(b'\n',&mut output)?;
 if output.len()>8*1024*1024 || output.last()!=Some(&b'\n'){return Err(invalid());}io::stdout().write_all(&output)?;Ok(())
}
fn main(){if run().is_err(){let _=writeln!(io::stderr(),"Bridge peer verification or bounded exchange failed");std::process::exit(1);}}
