#!/usr/bin/env node
/**
 * 免交互 SSH 助手（走 paramiko，密码从环境变量 EC2_PASS 读取，不落盘/不进日志）。
 *
 * 本地工具无 sshpass/plink/expect，ssh 直接跑会卡在密码提示；此脚本用 Python
 * paramiko 走环境变量传密码，实现非交互的命令执行与文件上传。
 *
 * 用法（先 export EC2_PASS='<密码>'，同一条命令内设置以免留在 shell 历史）：
 *   EC2_PASS='xxx' node scripts/ssh-run.mjs exec "<shell 命令>"
 *   EC2_PASS='xxx' node scripts/ssh-run.mjs put <本地文件> <远程路径>
 *   EC2_PASS='xxx' node scripts/ssh-run.mjs get <远程文件> <本地路径>   # 下载备份
 *   EC2_PASS='xxx' node scripts/ssh-run.mjs test          # 只测连通性
 *
 * 安全：密码只读自 process.env.EC2_PASS，不打印、不写文件、不写日志。
 *
 * ⚠️ 调用 put/get 时必须在命令行加 MSYS_NO_PATHCONV=1（放在 node 前）：
 *   MSYS_NO_PATHCONV=1 EC2_PASS='...' node scripts/ssh-run.mjs put ...
 * 原因：Git Bash(MSYS2) 会在参数传给 node 之前把 /tmp/x、/root/x 等 POSIX
 * 路径改写成 Windows 路径，导致远程 SFTP 路径错误（ENOENT）。exec 模式因为
 * 命令作为单个字符串在远程 shell 里解析，不受影响。
 */
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const mode = args[0];

if (!process.env.EC2_PASS) {
  console.error('缺少 EC2_PASS 环境变量（密码只从环境变量读，不落盘）');
  process.exit(2);
}
if (!mode) {
  console.error('用法: ssh-run.mjs <exec|put|test> [参数...]');
  process.exit(2);
}

const HOST = '101.201.211.182';
const USER = 'root';
const PORT = 22;

// 把实际工作交给内联 Python（paramiko），参数通过 argv 传，密码通过环境变量。
const py = String.raw`
import os, sys, paramiko
mode = sys.argv[1]
host, user, port = sys.argv[2], sys.argv[3], int(sys.argv[4])
pw = os.environ.get('EC2_PASS')
cli = paramiko.SSHClient()
cli.set_missing_host_key_policy(paramiko.AutoAddPolicy())
try:
    cli.connect(host, port=port, username=user, password=pw, timeout=20,
                allow_agent=False, look_for_keys=False)
except Exception as e:
    print('CONNECT_FAIL:', type(e).__name__, str(e))
    sys.exit(1)

if mode == 'test':
    stdin, stdout, stderr = cli.exec_command('whoami; hostname; echo SSH_OK')
    print(stdout.read().decode('utf8', 'replace').strip())
    err = stderr.read().decode('utf8', 'replace').strip()
    if err: print('STDERR:', err)
elif mode == 'exec':
    cmd = sys.argv[5]
    stdin, stdout, stderr = cli.exec_command(cmd, timeout=300)
    out = stdout.read().decode('utf8', 'replace')
    err = stderr.read().decode('utf8', 'replace')
    rc = stdout.channel.recv_exit_status()
    print(out, end='')
    if err.strip(): print('--- STDERR ---\n' + err, end='')
    print('\n--- EXIT', rc, '---')
elif mode == 'put':
    local, remote = sys.argv[5], sys.argv[6]
    sftp = cli.open_sftp()
    sftp.put(local, remote)
    st = sftp.stat(remote)
    print('PUT_OK', remote, st.st_size, 'bytes')
    sftp.close()
elif mode == 'get':
    remote, local = sys.argv[5], sys.argv[6]
    sftp = cli.open_sftp()
    sftp.get(remote, local)
    import os as _os
    print('GET_OK', local, _os.path.getsize(local), 'bytes')
    sftp.close()
cli.close()
`;

const pyArgs = [mode, HOST, USER, String(PORT), ...args.slice(1)];
const r = spawnSync('python3', ['-c', py, ...pyArgs], {
  encoding: 'utf8',
  env: { ...process.env },
  maxBuffer: 32 * 1024 * 1024,
});
if (r.stdout) process.stdout.write(r.stdout);
if (r.stderr) process.stderr.write(r.stderr);
process.exit(r.status ?? 1);
