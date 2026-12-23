using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using NUnit.Framework;
using Shouldly;

namespace Xpand.TestsLib.Common{
    public class LoggerTests{
        private static Process StartDecoy()
            => Process.Start(new ProcessStartInfo(new Logger().PowerShellName,
                "-NoLogo -NoProfile -Command \"Start-Sleep -Seconds 600\"") {
                UseShellExecute = false,
                CreateNoWindow = true
            });

        [Test]
        public void Starting_a_log_monitor_leaves_an_unrelated_PowerShell_process_alive(){
            using var decoy = StartDecoy();
            StreamWriter writer = null;
            using var connected = new ManualResetEventSlim();
            try{
                using var subscription = Logger.Writer(LogContext.All).Subscribe(streamWriter => {
                    writer = streamWriter;
                    connected.Set();
                });
                connected.Wait(TimeSpan.FromSeconds(20)).ShouldBeTrue();
                decoy.HasExited.ShouldBeFalse();
            }
            finally{
                writer?.Dispose();
                if (!decoy.HasExited){
                    decoy.Kill();
                }
            }
        }

        [Test]
        public void Two_log_writers_in_a_row_both_connect(){
            for (var i = 0; i < 2; i++){
                StreamWriter writer = null;
                using var connected = new ManualResetEventSlim();
                using var subscription = Logger.Writer(LogContext.All).Subscribe(streamWriter => {
                    writer = streamWriter;
                    connected.Set();
                });
                connected.Wait(TimeSpan.FromSeconds(20)).ShouldBeTrue($"writer {i + 1} did not connect");
                writer.Dispose();
            }
        }

        [Test]
        public void The_log_monitor_stops_itself_when_its_writer_is_disposed(){
            var logger = new Logger();
            StreamWriter writer = null;
            using var connected = new ManualResetEventSlim();
            using var subscription = logger.ConnectClient(LogContext.All).Subscribe(clientStream => {
                writer = clientStream.Writer();
                connected.Set();
            });
            connected.Wait(TimeSpan.FromSeconds(20)).ShouldBeTrue();
            logger.HasExited.ShouldBeFalse();
            writer.Dispose();
            logger.WaitForExit(15000).ShouldBeTrue();
        }
    }
}
