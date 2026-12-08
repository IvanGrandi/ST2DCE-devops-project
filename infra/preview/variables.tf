variable "pr_number" {
  description = "Number of the pull request. The environment lives in the namespace pr-<number>."
  type        = number

  validation {
    condition     = var.pr_number > 0 && floor(var.pr_number) == var.pr_number
    error_message = "pr_number must be a positive whole number."
  }
}

variable "kubeconfig_path" {
  description = "Kubeconfig file used to reach the cluster."
  type        = string
  default     = "~/.kube/config"
}

variable "kube_context" {
  description = "Kubeconfig context to use. Null means the current context."
  type        = string
  default     = null
}
