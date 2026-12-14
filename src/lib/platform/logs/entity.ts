/**
 * SHIELD: system logs — whom a log record belongs to. An application's own
 * records (no `log.source`) belong to its service, as before. A container's
 * belong to its workload (`k8s:<namespace>/<deployment|statefulset|daemonset|job|pod>`),
 * cluster events to the cluster (`k8s-events:<cluster>`), and everything else
 * an agent read (journal, files, syslog, Event Log) to its host (`host:<name>`).
 */
export const LOG_ENTITY = `multiIf(
	ResourceAttributes['log.source'] = '', ServiceName,
	ResourceAttributes['log.source'] = 'container', concat('k8s:', ResourceAttributes['k8s.namespace.name'], '/', coalesce(
		nullIf(ResourceAttributes['k8s.deployment.name'], ''), nullIf(ResourceAttributes['k8s.statefulset.name'], ''),
		nullIf(ResourceAttributes['k8s.daemonset.name'], ''), nullIf(ResourceAttributes['k8s.job.name'], ''),
		ResourceAttributes['k8s.pod.name'])),
	ResourceAttributes['log.source'] = 'k8s_event', concat('k8s-events:', ResourceAttributes['k8s.cluster.name']),
	concat('host:', ResourceAttributes['host.name']))`;
