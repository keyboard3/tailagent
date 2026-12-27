const origin='http://127.0.0.1:4327';
try {
  const response=await fetch(origin+'/api/web/restart',{
    method:'POST',headers:{Origin:origin,'X-Mobile-Request':'1'},
    signal:AbortSignal.timeout(15000)
  });
  if (!response.ok || !(await response.json()).restarted) throw new Error();
  console.log('网页服务已重启，执行端继续运行。');
} catch {
  console.error('未能确认网页服务重启。请检查本机 Relay 是否仍在运行。');
  process.exitCode=1;
}
