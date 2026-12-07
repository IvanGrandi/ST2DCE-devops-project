variable "cluster_name" {
  type    = string
  default = "devops"
}

variable "worker_count" {
  type    = number
  default = 1
}

variable "namespaces" {
  type    = list(string)
  default = ["dev", "prod", "monitoring"]
}