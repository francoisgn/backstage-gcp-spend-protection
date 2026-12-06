# Reference IAM bindings for the Backstage backend's service account (docs/iam-permissions.md). Adapt in your landing
# zone; every value is a variable. Enforcement bindings are opt-in (var.enable_enforcement).

variable "backstage_sa_email" {
  description = "Service account of the Backstage backend (<service-account-email>)."
  type        = string
}
variable "billing_account_id" {
  description = "Cloud Billing account id (<billing-account-id>)."
  type        = string
}
variable "query_project_id" {
  description = "Project that runs the BigQuery jobs (<gcp-project-id>)."
  type        = string
}
variable "export_project_id" {
  description = "Project of the billing export dataset."
  type        = string
}
variable "export_dataset_id" {
  description = "Dataset of the standard usage cost export."
  type        = string
}
variable "mutation_mode_api" {
  description = "true when gcpSpendProtection.mutationMode is api (the plugin writes budgets itself)."
  type        = bool
  default     = true
}

resource "google_project_iam_member" "bq_job_user" {
  project = var.query_project_id
  role    = "roles/bigquery.jobUser"
  member  = "serviceAccount:${var.backstage_sa_email}"
}

resource "google_bigquery_dataset_iam_member" "export_viewer" {
  project    = var.export_project_id
  dataset_id = var.export_dataset_id
  role       = "roles/bigquery.dataViewer"
  member     = "serviceAccount:${var.backstage_sa_email}"
}

resource "google_billing_account_iam_member" "budgets" {
  count              = var.mutation_mode_api ? 1 : 0
  billing_account_id = var.billing_account_id
  role               = "roles/billing.costsManager"
  member             = "serviceAccount:${var.backstage_sa_email}"
}
