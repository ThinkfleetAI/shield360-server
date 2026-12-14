// SHIELD: runtime security — Shield360's baseline Tetragon TracingPolicies,
// served by GET /api/downloads/tetragon-policies so a customer can
//
//   kubectl apply -f https://app.shield360.ai/api/downloads/tetragon-policies
//
// without access to the source repository. The text is the exact content of
// deploy/tetragon/policies/<file> (the image does not carry deploy/), kept equal
// by __tests__/lib/platform/runtime-security/tetragon-policies.test.ts. Change
// the file there, then paste it here and into
// docs/latest/shield360/runtime-security-tetragon.mdx.

import { createHash } from "crypto";

export type TetragonPolicy = {
	/** The TracingPolicy's metadata.name. */
	name: string;
	/** Its file in deploy/tetragon/policies. */
	file: string;
	yaml: string;
};

export const TETRAGON_POLICIES: readonly TetragonPolicy[] = Object.freeze([
	{
		name: "shield360-sensitive-files",
		file: "sensitive-files.yaml",
		yaml: `# SHIELD: runtime security — reads of protected files on the node or in any pod.
# Reported as process_kprobe events with policy_name shield360-sensitive-files;
# Shield360's "Sensitive file read on a node" detection fires on any match.
# The tools that read these files as part of their job (sshd, sudo, su,
# passwd, the PAM password checker) are left out. Service-account tokens are
# not watched by default: every app that talks to the Kubernetes API reads
# its own at start; add the path if you want those reads reported too.
apiVersion: cilium.io/v1alpha1
kind: TracingPolicy
metadata:
  name: shield360-sensitive-files
spec:
  kprobes:
    - call: security_file_permission
      syscall: false
      return: true
      args:
        - index: 0
          type: file
        - index: 1
          type: int
      returnArg:
        index: 0
        type: int
      returnArgAction: Post
      selectors:
        - matchArgs:
            - index: 0
              operator: Prefix
              values:
                - /etc/shadow
                - /etc/gshadow
                - /etc/sudoers
                - /root/.ssh
                - /root/.aws
                - /root/.kube
                - /root/.config/gcloud
            - index: 1
              operator: Mask
              values:
                - "4" # MAY_READ
          matchBinaries:
            - operator: NotIn
              values:
                - /usr/sbin/sshd
                - /usr/bin/sudo
                - /usr/bin/su
                - /bin/su
                - /usr/bin/passwd
                - /usr/sbin/unix_chkpwd
`,
	},
	{
		name: "shield360-privilege-escalation",
		file: "privilege-escalation.yaml",
		yaml: `# SHIELD: runtime security — a process becoming root. Reported as
# process_kprobe events with policy_name shield360-privilege-escalation;
# Shield360's "Privilege escalation on a node" detection fires on any match.
# setuid(0) and setgid(0) by the tools whose job that is (sudo, su, login,
# sshd, cron, systemd) are left out.
apiVersion: cilium.io/v1alpha1
kind: TracingPolicy
metadata:
  name: shield360-privilege-escalation
spec:
  kprobes:
    - call: sys_setuid
      syscall: true
      args:
        - index: 0
          type: int
      selectors:
        - matchArgs:
            - index: 0
              operator: Equal
              values:
                - "0"
          matchBinaries: &trusted
            - operator: NotIn
              values:
                - /usr/bin/sudo
                - /usr/bin/su
                - /bin/su
                - /usr/bin/login
                - /bin/login
                - /usr/sbin/sshd
                - /usr/sbin/cron
                - /usr/sbin/crond
                - /usr/lib/systemd/systemd
                - /lib/systemd/systemd
    - call: sys_setgid
      syscall: true
      args:
        - index: 0
          type: int
      selectors:
        - matchArgs:
            - index: 0
              operator: Equal
              values:
                - "0"
          matchBinaries: *trusted
`,
	},
	{
		name: "shield360-outbound-connections",
		file: "outbound-connections.yaml",
		yaml: `# SHIELD: runtime security — TCP connections to public addresses. Reported as
# process_kprobe events with policy_name shield360-outbound-connections, with
# the process, pod and destination; Shield360's "Burst of outbound connections
# from a node" detection fires at 50 in 15 minutes. Private, loopback and
# link-local ranges are left out except the cloud metadata address
# (169.254.169.254), which a workload reading credentials from is worth seeing.
# A busy cluster sends many: start with it, then narrow it to the namespaces
# that should not talk to the internet (selectors: matchNamespaces).
apiVersion: cilium.io/v1alpha1
kind: TracingPolicy
metadata:
  name: shield360-outbound-connections
spec:
  kprobes:
    - call: tcp_connect
      syscall: false
      args:
        - index: 0
          type: sock
      selectors:
        - matchArgs:
            - index: 0
              operator: NotDAddr
              values:
                - 127.0.0.0/8
                - 10.0.0.0/8
                - 172.16.0.0/12
                - 192.168.0.0/16
                - 100.64.0.0/10
                - ::1/128
                - fc00::/7
                - fe80::/10
`,
	},
]);

/** The policies as one multi-document YAML stream, in a fixed order. */
export function tetragonPolicyBundle(names?: readonly string[]): string {
	const chosen = names?.length ? TETRAGON_POLICIES.filter((p) => names.includes(p.name)) : TETRAGON_POLICIES;
	return chosen.map((p) => p.yaml.trimEnd() + "\n").join("---\n");
}

export function findTetragonPolicy(name: string): TetragonPolicy | undefined {
	return TETRAGON_POLICIES.find((p) => p.name === name);
}

/** A strong ETag for a body. */
export function tetragonPolicyEtag(body: string): string {
	return `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;
}
