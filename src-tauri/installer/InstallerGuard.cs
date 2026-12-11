using System;
using System.IO;
using System.Net;
using System.Diagnostics;
using System.Security.Principal;
using System.Security.AccessControl;
using System.Security.Cryptography.X509Certificates;
using System.Reflection;
using System.Runtime.InteropServices;
using Microsoft.Win32;
using System.Windows.Forms;
[assembly:System.Reflection.AssemblyVersion("0.2.2.0")]
namespace CloudToolsInstaller {
 public static class Guard {
  const string Upgrade="{167335A0-781C-5091-83F8-2FCC56B87BF8}";
  const string Product="{B332870E-6A13-4C23-B0EE-D64CC38CBA70}";
  const string RuntimeKey=@"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
  public static readonly Version Minimum=new Version(109,0,1518,78);
  [DllImport("msi.dll",CharSet=CharSet.Unicode)] static extern uint MsiEnumRelatedProducts(string u,uint reserved,uint index,System.Text.StringBuilder product);
  [DllImport("msi.dll",CharSet=CharSet.Unicode)] static extern int MsiQueryProductState(string product);
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct WINTRUST_FILE_INFO {public uint size;public string file;public IntPtr handle;public IntPtr subject;}
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct WINTRUST_DATA {public uint size;public IntPtr policy,callback;public uint ui,revocation,choice;public IntPtr file;public uint state;public IntPtr stateData;public string url;public uint flags,context;}
  [DllImport("wintrust.dll",ExactSpelling=true,CharSet=CharSet.Unicode)] static extern int WinVerifyTrust(IntPtr hwnd,ref Guid action,ref WINTRUST_DATA data);
  static void Log(string text){Trace.WriteLine("CloudTools installer: "+text);Console.Error.WriteLine("CloudTools installer: "+text);}
  public static bool Compatible(string text){Version v;return Version.TryParse(text,out v)&&v>=Minimum;}
  public static bool ValidPath(string proposed,string local){return String.Equals(Path.GetFullPath(proposed).TrimEnd('\\'),Path.Combine(local,"Programs","CloudTools").TrimEnd('\\'),StringComparison.OrdinalIgnoreCase);}
  public static bool RuntimePresent(){foreach(var hive in new[]{RegistryHive.CurrentUser,RegistryHive.LocalMachine})foreach(var view in new[]{RegistryView.Registry32,RegistryView.Registry64})using(var root=RegistryKey.OpenBaseKey(hive,view))using(var key=root.OpenSubKey(RuntimeKey)){if(key!=null&&Compatible(Convert.ToString(key.GetValue("pv"))))return true;}return false;}
  static void CheckPath(string proposed,bool requireEmpty){
   string local=Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
   if(!ValidPath(proposed,local))throw new Exception("Only %LOCALAPPDATA%\\Programs\\CloudTools is supported.");
   var sid=WindowsIdentity.GetCurrent().User;
   for(string p=Path.GetFullPath(proposed).TrimEnd('\\');p!=null;p=Path.GetDirectoryName(p)){
    if(String.Equals(p,Path.GetPathRoot(p),StringComparison.OrdinalIgnoreCase))break;
    if(File.Exists(p))throw new Exception("The installation path contains a file.");
    if(Directory.Exists(p)){
     if((File.GetAttributes(p)&FileAttributes.ReparsePoint)!=0)throw new Exception("Reparse points in the installation path are not supported.");
     if(p.Length>local.Length&&!sid.Equals(Directory.GetAccessControl(p).GetOwner(typeof(SecurityIdentifier))))throw new Exception("The installation directory must belong to the current user.");
    }
   }
   if(requireEmpty&&Directory.Exists(proposed)&&Directory.GetFileSystemEntries(proposed).Length!=0)throw new Exception("The destination is not empty. Preserve its contents and resolve the existing installation manually.");
  }
  static void CheckExisting(){
   if(MsiQueryProductState(Product)!=-1)throw new Exception("An existing or advertised CloudTools MSI identity is present. Reinstall/repair and migration are blocked pending qualification.");
   var b=new System.Text.StringBuilder(39);uint rc=MsiEnumRelatedProducts(Upgrade,0,0,b);
   if(rc==0)throw new Exception("A related CloudTools MSI is present. Upgrade, same-version reinstall and downgrade are blocked before installation.");
   if(rc!=259)throw new Exception("Unable to safely enumerate related MSI products: "+rc);
   foreach(var hive in new[]{RegistryHive.CurrentUser,RegistryHive.LocalMachine})foreach(var view in new[]{RegistryView.Registry32,RegistryView.Registry64})using(var root=RegistryKey.OpenBaseKey(hive,view)){
    using(var key=root.OpenSubKey(@"Software\cloudtools\CloudTools")){if(key!=null)throw new Exception("An existing/stale CloudTools registration is present. No automatic removal or migration is performed.");}
    using(var arp=root.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall"))if(arp!=null)foreach(string name in arp.GetSubKeyNames())using(var key=arp.OpenSubKey(name)){
     if(key==null)throw new Exception("Cannot read an uninstall registration.");
     string display=Convert.ToString(key.GetValue("DisplayName"));
     if(name.Equals(Product,StringComparison.OrdinalIgnoreCase)||name.Equals("com.cloudtools.app",StringComparison.OrdinalIgnoreCase)||display.StartsWith("CloudTools",StringComparison.OrdinalIgnoreCase))throw new Exception("Existing, historical or ambiguous CloudTools installation detected. Use the supported Windows uninstall manually, preserving all user data, then retry. Downgrades and automatic cross-format removal are blocked.");
    }
   }
  }
  static void VerifyMicrosoft(string path){
   var fi=new WINTRUST_FILE_INFO{size=(uint)Marshal.SizeOf(typeof(WINTRUST_FILE_INFO)),file=path};IntPtr ptr=Marshal.AllocHGlobal(Marshal.SizeOf(fi));
   try{Marshal.StructureToPtr(fi,ptr,false);var data=new WINTRUST_DATA{size=(uint)Marshal.SizeOf(typeof(WINTRUST_DATA)),ui=2,revocation=1,choice=1,file=ptr,flags=0x80};var id=new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");int rc=WinVerifyTrust(IntPtr.Zero,ref id,ref data);if(rc!=0)throw new Exception("Downloaded WebView2 bootstrapper trust validation failed: "+rc);
    var cert=new X509Certificate2(X509Certificate.CreateFromSignedFile(path));if(!cert.GetNameInfo(X509NameType.SimpleName,false).Equals("Microsoft Corporation",StringComparison.Ordinal))throw new Exception("WebView2 signer is not Microsoft Corporation.");
   }finally{Marshal.DestroyStructure(ptr,typeof(WINTRUST_FILE_INFO));Marshal.FreeHGlobal(ptr);}
  }
  static void Prerequisite(bool interactive){
   if(RuntimePresent()){Log("compatible WebView2 present; no network or child process");return;}
   if(!interactive)throw new Exception("Compatible WebView2 is missing. Silent/passive/update installation cannot provide interactive prerequisite consent. Run setup interactively.");
   var result=MessageBox.Show("CloudTools requires Microsoft Edge WebView2 (109.0.1518.78 or newer). Download and run Microsoft's WebView2 installer now? This can use the network and launch a Microsoft installer. No CloudTools payload has been installed. Choose No to cancel the entire installation.","CloudTools — WebView2 consent",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2);
   if(result!=DialogResult.Yes)throw new Exception("WebView2 consent declined; complete installation cancelled.");
   Log("explicit WebView2 consent granted");
   string dir=Path.Combine(Path.GetTempPath(),"CloudTools-WebView2-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(dir);
   string file=Path.Combine(dir,"MicrosoftEdgeWebview2Setup.exe");
   try{
    ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12;
    using(var web=new WebClient())web.DownloadFile("https://go.microsoft.com/fwlink/p/?LinkId=2124703",file);
    VerifyMicrosoft(file);
    using(var child=Process.Start(new ProcessStartInfo(file,"/install"){UseShellExecute=false,WorkingDirectory=dir})){
     if(child==null)throw new Exception("WebView2 child process did not start.");
     if(!child.WaitForExit(900000))throw new Exception("WebView2 installation timed out. CloudTools installation aborted; the Microsoft process is not force-closed.");
     Log("WebView2 child exit "+child.ExitCode);if(child.ExitCode!=0&&child.ExitCode!=3010)throw new Exception("WebView2 installation failed or was cancelled; exit "+child.ExitCode);
    }
    if(!RuntimePresent())throw new Exception("Compatible WebView2 still not detected. CloudTools installation cancelled; retry after completing Microsoft setup.");
   }finally{try{if(File.Exists(file))File.Delete(file);if(Directory.Exists(dir))Directory.Delete(dir,false);}catch(Exception e){Log("temporary prerequisite cleanup: "+e.Message);}}
  }
  static string ReadShortcutTarget(string path){
   Type shellType=Type.GetTypeFromProgID("WScript.Shell");
   if(shellType==null)throw new Exception("Windows shortcut support is unavailable.");
   object shell=null,shortcut=null;
   try{
    shell=Activator.CreateInstance(shellType);
    shortcut=shellType.InvokeMember("CreateShortcut",BindingFlags.InvokeMethod,null,shell,new object[]{path});
    return Convert.ToString(shortcut.GetType().InvokeMember("TargetPath",BindingFlags.GetProperty,null,shortcut,null));
   }finally{
    if(shortcut!=null&&Marshal.IsComObject(shortcut))Marshal.FinalReleaseComObject(shortcut);
    if(shell!=null&&Marshal.IsComObject(shell))Marshal.FinalReleaseComObject(shell);
   }
  }
  static bool ShortcutOwnedOrAbsent(string path,string target){
   if(!File.Exists(path))return true;
   if((File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)return false;
   string actual=ReadShortcutTarget(path);
   if(String.IsNullOrWhiteSpace(actual))return false;
   return String.Equals(Path.GetFullPath(actual).TrimEnd('\\'),Path.GetFullPath(target).TrimEnd('\\'),StringComparison.OrdinalIgnoreCase);
  }
  static void CheckShortcut(string path,string target){
   if(!ShortcutOwnedOrAbsent(path,target))throw new Exception("An existing CloudTools shortcut is not owned by this installation.");
  }
  static int OwnedShortcut(string path,string target){
   try{return ShortcutOwnedOrAbsent(path,target)?0:2;}catch(Exception e){Log("shortcut ownership check: "+e.Message);return 2;}
  }
  static void CheckUninstallOwnership(string proposed,string format){
   CheckPath(proposed,false);
   string nested=Path.Combine(proposed,"claude-code");
   if(Directory.Exists(nested)&&(File.GetAttributes(nested)&FileAttributes.ReparsePoint)!=0)throw new Exception("Uninstall payload directory is a reparse point.");
   if(format!="msi"&&format!="nsis")throw new Exception("Unknown uninstall installer format.");
   using(var key=Registry.CurrentUser.OpenSubKey(@"Software\cloudtools\CloudTools")){
    if(key==null)throw new Exception("Installer ownership could not be established.");
    string install=Convert.ToString(key.GetValue("InstallDir"));
    string registered=Convert.ToString(key.GetValue("InstallerFormat"));
    if(!ValidPath(install,Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData))||!String.Equals(Path.GetFullPath(install).TrimEnd('\\'),Path.GetFullPath(proposed).TrimEnd('\\'),StringComparison.OrdinalIgnoreCase)||registered!=format)throw new Exception("Installer ownership could not be established. No files removed.");
   }
  }
  [STAThread] public static int Main(string[] args){bool interactive=false;try{
   if(args.Length==3&&args[0]=="--validate-shortcut"){CheckShortcut(args[1],args[2]);return 0;}
   if(args.Length==3&&args[0]=="--owned-shortcut"){return OwnedShortcut(args[1],args[2]);}
   if(args.Length==3&&args[0]=="--validate-uninstall"){CheckUninstallOwnership(args[1],args[2]);return 0;}
   if(args.Length==2&&args[0]=="--validate-uninstall")throw new Exception("Uninstall ownership context is required.");
   if(args.Length!=4||args[0]!="--preflight")throw new Exception("Invalid installer preflight arguments.");
   interactive=args[1]=="interactive";
   if(args[1]!="interactive"&&args[1]!="unattended")throw new Exception("Unknown installer mode.");
   if(args[3]!="msi"&&args[3]!="nsis")throw new Exception("Unknown installer format.");
   if(Environment.Is64BitOperatingSystem==false)throw new Exception("CloudTools requires x64 Windows.");
   CheckExisting();CheckPath(args[2],true);Prerequisite(interactive);Log("preflight passed");return 0;
  }catch(Exception e){Log(e.Message);if(interactive)MessageBox.Show(e.Message,"CloudTools installation stopped",MessageBoxButtons.OK,MessageBoxIcon.Error);return 1603;}}
 }
}
