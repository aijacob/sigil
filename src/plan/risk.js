/**
 * Risk categories. Each has path patterns (matched on POSIX relative
 * paths) and text patterns (matched on task titles and descriptions).
 * A task touching a category listed in policy.requireApproval needs an
 * explicit approval, even in auto mode.
 */
export const RISK_CATEGORIES = {
  auth: {
    label: 'Authentication and access control',
    paths: /(^|\/)(auth|authn|authz|login|logout|signin|signup|session|sessions|oauth|sso|jwt|passwords?|permissions?|acl|rbac|middleware\/auth)/i,
    text: /\b(auth|authenticat\w*|authori[sz]\w*|login|log in|sign[- ]?in|session|oauth|sso|jwt|password|permission|rbac|access control)\b/i,
  },
  payments: {
    label: 'Payments and billing',
    paths: /(payment|billing|checkout|stripe|invoice|subscription|paypal|pricing|refund)/i,
    text: /\b(payment|billing|checkout|stripe|invoice|subscription|paypal|refund|charge)\w*\b/i,
  },
  migrations: {
    label: 'Database schema and migrations',
    paths: /(?:^|\/)(?:migrations?|migrate|alembic|db\/schema)(?:\/|$)|(?:^|\/)(?:prisma\/schema\.prisma|schema\.sql)$|\.sql$/i,
    text: /\b(migration|migrate|schema change|alter table|add column|drop column)\b/i,
  },
  deletion: {
    label: 'Deleting data or code',
    paths: null,
    text: /\b(delete|remove|drop|purge|truncate|wipe|destroy|deprecate and remove)\b/i,
  },
  dependencies: {
    label: 'Dependency changes',
    paths: /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|requirements[^/]*\.txt|pyproject\.toml|poetry\.lock|uv\.lock|Pipfile(\.lock)?|go\.(mod|sum)|Cargo\.(toml|lock)|Gemfile(\.lock)?|composer\.(json|lock)|pom\.xml|build\.gradle(\.kts)?)$/i,
    text: /\b(upgrade|bump|update|install|add)\b[^.]{0,30}\b(dependenc\w*|package|library|version|sdk)\b/i,
  },
  ci: {
    label: 'CI and release pipelines',
    paths: /(^|\/)(\.github\/workflows|\.gitlab-ci\.yml|Jenkinsfile|\.circleci|azure-pipelines\.yml|\.buildkite|release\.config)/i,
    text: /\b(ci|pipeline|workflow|github actions?|release process|deploy script)\b/i,
  },
  infra: {
    label: 'Infrastructure and deployment',
    paths: /(\.tf$|\.tfvars$|(^|\/)terraform\/|Dockerfile|docker-compose|(^|\/)(k8s|kubernetes|helm|charts|infra|deploy|ansible)\/|serverless\.ya?ml|cdk\.json|pulumi)/i,
    text: /\b(terraform|kubernetes|k8s|docker|helm|infrastructure|deploy(ment)?|dns|load balancer|iam)\b/i,
  },
  secrets: {
    label: 'Secrets and credentials',
    paths: /(^|\/)(\.env(\..*)?|secrets?\/|.*\.pem|.*\.key|id_rsa|credentials)/i,
    text: /\b(secret|credential|api key|private key|token rotation|vault)\b/i,
  },
};

/** Risk categories for a set of file paths. */
export function risksForPaths(paths) {
  const out = new Set();
  for (const p of paths || []) {
    for (const [cat, def] of Object.entries(RISK_CATEGORIES)) {
      if (def.paths && def.paths.test(p)) out.add(cat);
    }
  }
  return [...out];
}

/** Risk categories for free text (task title and description). */
export function risksForText(text) {
  const out = new Set();
  for (const [cat, def] of Object.entries(RISK_CATEGORIES)) {
    if (def.text && def.text.test(text || '')) out.add(cat);
  }
  return [...out];
}

/** Combined risk assessment for a task. */
export function assessTaskRisk(task) {
  const fromText = risksForText(`${task.title || ''}\n${task.description || ''}`);
  const fromPaths = risksForPaths(task.files || []);
  return [...new Set([...fromText, ...fromPaths])].sort();
}

/** Categories that need explicit approval under the policy. */
export function approvalNeeded(risks, policy) {
  const required = new Set(policy?.requireApproval || []);
  return risks.filter((r) => required.has(r));
}
