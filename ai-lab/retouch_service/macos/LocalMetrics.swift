import Foundation
import Darwin

/// Lightweight real counters: no ps subprocess, no files or network.
final class LocalMetrics {
    struct Snapshot {
        var engineCPU: Double?
        var engineRSS: UInt64?
        var hostCPU: Double?
        var hostAvailable: UInt64?
        var hostTotal: UInt64
        var engineProcesses: Int
    }
    private struct ProcessCounter {
        let start: UInt64
        let cpu: UInt64 // proc_pid_rusage reports Mach absolute-time units
        let rss: UInt64
    }
    private var previousProcesses: [pid_t:ProcessCounter] = [:]
    private var previousEngineTime: Double?
    private var previousHost: (busy:UInt64,total:UInt64)?
    private var previousRoot: pid_t?
    private static let nanosPerTick:Double = {
        var timebase=mach_timebase_info_data_t()
        guard mach_timebase_info(&timebase)==KERN_SUCCESS,timebase.denom>0 else{return 1}
        return Double(timebase.numer)/Double(timebase.denom)
    }()

    private static func processCounter(_ pid: pid_t) -> ProcessCounter? {
        var info=rusage_info_v2()
        let rc=withUnsafeMutablePointer(to:&info) { ptr in
            ptr.withMemoryRebound(to:rusage_info_t?.self,capacity:1) {
                proc_pid_rusage(pid, RUSAGE_INFO_V2, $0)
            }
        }
        guard rc == 0 else { return nil }
        return ProcessCounter(start:info.ri_proc_start_abstime,
                              cpu:info.ri_user_time+info.ri_system_time,
                              rss:info.ri_resident_size)
    }

    private static func processTree(root: pid_t)->[pid_t:ProcessCounter] {
        // Worker is a single process plus native threads; follow its own
        // descendants too if a dependency creates a helper. Bound enumeration.
        var counters:[pid_t:ProcessCounter]=[:]
        var pending=[root], seen=Set<pid_t>()
        while let pid=pending.popLast(),seen.count<256 {
            if pid<=0 || !seen.insert(pid).inserted {continue}
            guard let counter=processCounter(pid) else { continue }
            counters[pid]=counter
            var children=[pid_t](repeating:0,count:256)
            let bytes=children.withUnsafeMutableBytes {
                proc_listchildpids(pid,$0.baseAddress,Int32($0.count))
            }
            if bytes>0 {
                pending += children.prefix(min(children.count,Int(bytes)/MemoryLayout<pid_t>.stride)).filter{$0>0}
            }
        }
        return counters
    }

    private static func hostCounters()->((busy:UInt64,total:UInt64)?, UInt64?) {
        let host=mach_host_self()
        defer {mach_port_deallocate(mach_task_self_,host)}
        var cpu=host_cpu_load_info_data_t()
        var cpuCount=mach_msg_type_number_t(MemoryLayout<host_cpu_load_info_data_t>.stride/MemoryLayout<integer_t>.stride)
        let cpuRC=withUnsafeMutablePointer(to:&cpu){ptr in
            ptr.withMemoryRebound(to:integer_t.self,capacity:Int(cpuCount)){
                host_statistics(host,HOST_CPU_LOAD_INFO,$0,&cpuCount)
            }
        }
        var ticks:(busy:UInt64,total:UInt64)?
        if cpuRC == KERN_SUCCESS {
            let busy=UInt64(cpu.cpu_ticks.0)+UInt64(cpu.cpu_ticks.1)+UInt64(cpu.cpu_ticks.3)
            ticks=(busy,busy+UInt64(cpu.cpu_ticks.2))
        }
        var vm=vm_statistics64_data_t()
        var vmCount=mach_msg_type_number_t(MemoryLayout<vm_statistics64_data_t>.stride/MemoryLayout<integer_t>.stride)
        let vmRC=withUnsafeMutablePointer(to:&vm){ptr in
            ptr.withMemoryRebound(to:integer_t.self,capacity:Int(vmCount)){
                host_statistics64(host,HOST_VM_INFO64,$0,&vmCount)
            }
        }
        // free already includes speculative. Inactive is reclaimable on
        // demand but not guaranteed free, so label as an availability estimate.
        let available:UInt64?=vmRC == KERN_SUCCESS ?
            min(ProcessInfo.processInfo.physicalMemory,(UInt64(vm.free_count)+UInt64(vm.inactive_count))*UInt64(getpagesize())) : nil
        return (ticks,available)
    }

    func sample(root: pid_t?) -> Snapshot {
        let now=ProcessInfo.processInfo.systemUptime
        let (host, available)=Self.hostCounters()
        var hostCPU:Double?
        if let h=host,let old=previousHost,h.total>old.total,h.busy>=old.busy {
            hostCPU=min(100,max(0,Double(h.busy-old.busy)/Double(h.total-old.total)*100))
        }
        previousHost=host
        if root != previousRoot {previousProcesses=[:];previousEngineTime=nil;previousRoot=root}
        var engineCPU:Double?, engineRSS:UInt64?, engineProcesses=0
        if let root=root {
            let counters=Self.processTree(root:root)
            engineProcesses=counters.count
            if !counters.isEmpty {
                engineRSS=counters.values.reduce(UInt64(0)){$0+$1.rss}
                if let before=previousEngineTime, now>before {
                    var delta:UInt64=0
                    var comparable=false
                    for (pid,counter) in counters {
                        if let old=previousProcesses[pid],old.start==counter.start,counter.cpu>=old.cpu {
                            delta += counter.cpu-old.cpu
                            comparable=true
                        }
                    }
                    if comparable { engineCPU=Double(delta)*Self.nanosPerTick/1_000_000_000/(now-before)*100 }
                }
            }
            previousProcesses=counters
            previousEngineTime=now
        }
        return Snapshot(engineCPU:engineCPU,engineRSS:engineRSS,hostCPU:hostCPU,
                        hostAvailable:available,hostTotal:ProcessInfo.processInfo.physicalMemory,
                        engineProcesses:engineProcesses)
    }
}
