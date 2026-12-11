// Isolated presentation fixture. Never imported by the product entry point; no provider evidence.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatComposer, ChatMessage, ChatTranscript } from "../../src/components/ChatPrimitives";
import "../../src/App.css";
import "../../src/components/PiChats.css";
const markdown = `# Renderer acceptance fixture

**This is synthetic presentation test content, not a provider response.**

سلام فارسی — English mixed text ۱۲۳ 😀

## Readable structure

- First list item with **strong** and *emphasis*.
- Second item with \`inline code\`.

> A blockquote with a [safe link](https://example.com).

| Language | Content |
| --- | --- |
| فارسی | سلام دنیا |
| English | A table value |

\`\`\`typescript
export function hello(name: string) {
  return "Hello " + name;
}
// ${"long_code_token_".repeat(35)}
\`\`\`

<script>window.__unsafe = true</script>

[unsafe](javascript:window.__unsafe=true)
![image must not fetch](https://example.com/tracking.png)

${Array.from({length:14},(_,i)=>`Paragraph ${i + 1}. ${"A long answer remains readable and scrollable. ".repeat(7)}`).join("\n\n")}
`;
function Fixture() {
 const [draft,setDraft]=useState(""); const [sends,setSends]=useState(0); const [stops,setStops]=useState(0);
 const [streaming,setStreaming]=useState(false); const [disabled,setDisabled]=useState(false); const [enterSend,setEnterSend]=useState(true);const [live,setLive]=useState("");
 return <div className="assistant-chats runtime-pi" style={{height:"100dvh",background:"#14181b"}}>
  <header className="assistant-runtime-toolbar" style={{flexWrap:"wrap",height:"auto",minHeight:64,fontSize:10,padding:8,gap:8}}><strong>Isolated renderer fixture</strong><small>No provider evidence</small><button onClick={()=>{setStreaming(true);setLive("Streaming test…");}}>Begin stream</button><button onClick={()=>setLive(value=>value+"\n\n"+"Additional test content. ".repeat(100))}>Append chunk</button><button onClick={()=>setDisabled(value=>!value)}>Toggle disabled</button><button onClick={()=>setEnterSend(value=>!value)}>Toggle Enter preference</button><output aria-label="Counters">{sends}:{stops}</output></header>
  <ChatTranscript identity="fixture"><ChatMessage role="user" assistant="Pi" text="سلام — mixed Unicode user message"/><ChatMessage role="assistant" assistant="Pi" text={markdown}/>{streaming&&<ChatMessage role="assistant" assistant="Pi" text={live} streaming/>}</ChatTranscript>
  <ChatComposer value={draft} onChange={setDraft} assistant="Pi" streaming={streaming} disabled={disabled} enterSend={enterSend} onSend={()=>{setSends(n=>n+1);setDraft("");}} onStop={()=>{setStops(n=>n+1);setStreaming(false);}} hint="Synthetic presentation fixture" />
 </div>;
}
createRoot(document.getElementById("root")!).render(<Fixture/>);
