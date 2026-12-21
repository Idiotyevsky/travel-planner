import { type ReactNode } from 'react';
import { openExternal } from '../../platform/bridge';

// Render a small Markdown subset as React nodes. No raw HTML or remote images.
function inline(line:string) {
  return line.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g).map((str,i)=>{
    if(i%2===0)return str;
    if(str.startsWith('**'))return <strong key={i}>{str.slice(2,-2)}</strong>;
    if(str.startsWith('`'))return <code key={i}>{str.slice(1,-1)}</code>;
    const [label,url]=str.slice(1,-1).split('](');
    return <a key={i} href={url} onClick={e=>{e.preventDefault();void openExternal(url).catch(()=>{});}}>{label}</a>;
  });
}
const cells=(line:string)=>line.trim().replace(/^\||\|$/g,'').split('|').map(v=>v.trim());
export function ChatText({text}:{text:string}) {
  const lines=text.split(/\r?\n/), nodes:ReactNode[]=[];
  for(let i=0;i<lines.length;i++){
    const line=lines[i].trim();
    if(!line)continue;
    if(line.includes('|') && lines[i+1]?.includes('|') && cells(lines[i+1]).every(c=>/^:?-{2,}:?$/.test(c))){
      const start=i,rows=[cells(line)];
      i++;
      while(lines[i+1]?.includes('|'))rows.push(cells(lines[++i]));
      nodes.push(<div className="cr-scroll" key={start}><table><tbody>{rows.map((r,n)=>
        <tr key={n}>{r.map((v,k)=>n?<td key={k}>{inline(v)}</td>:<th key={k}>{inline(v)}</th>)}</tr>)}</tbody></table></div>);
    }else if(/^#{1,6} /.test(line))nodes.push(<h3 key={i}>{inline(line.replace(/^#+ /,''))}</h3>);
    else if(/^[-*+] /.test(line)){
      const start=i,items=[line.slice(2)];
      while(/^[-*+] /.test(lines[i+1]?.trim()||''))items.push(lines[++i].trim().slice(2));
      nodes.push(<ul key={start}>{items.map((v,k)=><li key={k}>{inline(v)}</li>)}</ul>);
    }else nodes.push(<p key={i}>{inline(line)}</p>);
  }
  return <div className="cr-reply cr-prose">{nodes}</div>;
}
