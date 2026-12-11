"""Allowlisted provider failure metadata: never return raw messages or credentials."""
import re

def provider_failures(snapshot):
    failures=[]
    for message in snapshot.get('messages',[]):
        if message.get('role')!='assistant' or message.get('stopReason')!='error':
            continue
        text=str(message.get('errorMessage',''))
        status=re.search(r'(?i)(?:http(?: status)?|status(?: code)?|api error)[\s:=(]*(\d{3})\b',text)
        labels=[]
        for label,pattern in [
            ('connection',r'(?i)connection|ECONN|fetch failed|socket'),
            ('timeout',r'(?i)timed? ?out|ETIMEDOUT'),
            ('dns',r'(?i)ENOTFOUND|EAI_AGAIN|name resolution'),
            ('tls',r'(?i)certificate|TLS|SSL'),
            ('rateLimit',r'(?i)rate.?limit|too many requests'),
            ('authentication',r'(?i)unauthorized|invalid api key|authentication'),
            ('capacity',r'(?i)overload|capacity|unavailable'),
        ]:
            if re.search(pattern,text):labels.append(label)
        failures.append({'stopReason':'error','httpStatus':int(status[1]) if status else None,'categories':labels or ['unclassified'],'errorMessagePresent':bool(text)})
    return failures
